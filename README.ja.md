# kiku（規矩）

[English](README.md)

`DESIGN.md` と Tailwind CSS v4 の `@theme` を単一契約へ統合し、直交 7 `@layer` CSS のコンパイルとゼロテストの動的状態クロール検証を行う、AI 時代の基幹 UI CSS エンジンです。

## 主な特徴

- **v2.0.0。** npm パッケージ名は `@sakimyto/kiku`、CLI 名は引き続き `kiku` です。遅れて表示されるウィジェットの検出を改善し、未完了と成功を区別します。CLI・エディター連携・SARIF・配布バンドルのバージョン表記も統一しました。
- **`v1.1.0` 本番実戦強化（React 19 / Vite 7 / Tailwind CSS v4 / Cloudflare Workers 336ファイル本番アプリで実地検証済み）。** CSS Color 4 `hsl()`/`hsla()` および Chromium 上の Tailwind v4 計算値 `oklch()`/`color(srgb ...)` コントラスト復号、ダーク既定（`:root` ダーク＋`html.light`/`.light`＋`light:` バリアント）の一貫対応、相対 `@import "./..."`・`@theme static`/`reference`・独自 `--text-*` スケール解析、CSS Display Level 3（Flex/Grid 子要素・`line-clamp-*`・`absolute`/`fixed`）のブロック化、`TemplateExpression`/`cn()`/`buttonVariants()` AST 抽出、`overflow: hidden` 考慮の Range 重なり判定、React 19 向けネイティブ HTML 限定 `data-kiku-src` 計装を搭載しています。
- **`v1.0.0` 安定版プラットフォーム（`@property`・流動 `clamp()`・CDN バンドル＋SRI・Tailwind v3 AST インポート・12 Web Components / 14 Primitives）。** `--typed-properties` による型付き CSS `@property` 登録、`text-fluid-sm`..`4xl` / `p-fluid` / `gap-fluid` の `clamp()` 流体タイポグラフィ・余白、`backdrop:` / `popover-open:` / `supports-[...]:` および `overscroll-*` / `touch-*` / `content-auto` / `field-sizing-content` / `interpolate-size` に対応します。`kiku bundle` で SHA-256 SRI ハッシュ付きの静的/CDN 一式（`kiku.min.css`＋`kiku-runtime.js`＋`kiku-theme-init.js`）を生成でき、`kiku import tailwind.config.ts` で実行ゼロの安全な AST 解析により Tailwind v3 設定から直接移行できます。
- **Layer-2 Tree-Shaking・gzip 計測/予算・`@sakimyto/kiku/esbuild`・Web Components JSX 型。** `emitContractCss(..., { treeShake: true, usedUtilities, usedElements })` により未使用のロール・Layer-2 既定ルールを削減しつつ `<kiku-dialog>` が依存する `.k-button` 等の推移的依存を保持し、`gzipBytes` 計測と `kiku analyze --max-gzip-bytes` 予算強制を行えます。さらにゼロ依存 `@sakimyto/kiku/esbuild`（`esbuild` / `Bun.build` / `tsup` 向け `virtual:kiku.css`）と、`kiku typegen` による 12 種 `<kiku-*>` カスタム要素の `JSX.IntrinsicElements` 型出力（`--no-jsx` で無効化可）を備えています。
- **双方向デザインインポート（`kiku import`）・オフライン HTML 監査レポート（`--report-html`）・厳格検証（`kiku doctor --strict`）。** Figma Variables JSON（`parseFigmaVariablesJson` / `figmaVariablesPath`）・W3C DTCG・CSS 変数・Tailwind v4 `@theme` から `kiku.contract.json`＋`DESIGN.md`＋`theme.css` を一括取り込みできます。`check` / `verify` / `audit` の `--report-html <path>` は XSS エスケープ済みで `kiku verify` 自身が 0 エラー合格する単体 HTML レポートを出力し、`kiku doctor [target] --strict` で型最新化と `unsafe-*` / `data-kiku-ignore` を拒否します。
- **OKLCH アクセシブルパレット自動生成（`kiku palette`・`kiku init --brand`）。** 任意の 1 色（`#hex` や `oklch(...)`）から `light` / `dark` / WCAG AAA `high-contrast` テーマ一式を数学的に合成します。OKLCH 明度二分探索とガマット彩度減衰により、全意味ペアが `auditContractMatrix` と `kiku doctor` の AA/AAA 基準を確実に満たします。
- **7 レイヤー決定的クラス整形（`kiku fmt` ＋ LSP `textDocument/formatting`）。** TSX の `className`、`kiku()` 追加クラス、HTML/Astro/Svelte/Vue の静的 `class="..."` を `{...}` 動的式へ触れずに重複除去し、`role -> layout -> position/layer -> sizing/spacing -> surface/border -> typography -> motion -> variants -> unsafe-*` の順に整形します（CI 用 `--check` / 書き換え `--write`）。
- **ゼロ依存 LSP（`kiku lsp`）・Zero-FOUC テーマ切替（`@sakimyto/kiku/theme`）・複数ルート＆予算強制。** `kiku lsp` は保存前バッファを含むリアルタイム診断、ロール/バリアント/トークン補完、hover 時の WCAG AA コントラスト対比表、quickfix `codeAction`、ドキュメント整形を返します。SSR 安全な `createThemeController()` と `<600` バイトの `getThemeInitScript()` で初回描画前のダークチラつきを防ぎ、`kiku verify <url> --routes /,/settings`（JSON/pretty/SARIF）と `kiku analyze --max-css-bytes --min-adoption --max-unused-tokens` で CI 予算を強制できます。
- **モダン CSS ネイティブ出力 ＆ デザインツール出力（`css-vars`・`figma-variables`）。** `color-scheme: light/dark` 出力、`/0..100` の `color-mix(in oklab, ...)` 透明度修飾子、名前付き `@container/sidebar`＋`@md/sidebar:`、View Transitions（`view-transition-[...]`）、SVG/キャレット/下線色の契約トークン（`fill-ink-*`, `stroke-border-*`, `caret-surface-*`, `decoration-*`）、契約限定グラデーション、`before:`/`after:`/`selection:`/`aria-current:`/`hover-device:`/`group-focus-within:`/`peer-checked:`、および `@scope` 外出しの tree-shaken `@keyframes kiku-spin`/`kiku-pulse` を生成します。`kiku export` は DTCG・変数専用 CSS（`css-vars`）・Figma Variables JSON（`figma-variables`）・Tailwind v4・TypeScript トークン（`ts`）を出力できます。
- **契約継承（`extends`）・JSON 契約（`kiku.contract.json`）・JSON Schema。** プリセット名（`"minimal" | "editorial" | "industrial"`）・相対 `.json`/`.ts`・配列・インラインオブジェクトの循環参照検出付き継承に対応し、Draft 2020-12 JSON Schema（`kiku schema --kind contract|dtcg`）を出力します。また `defaultVariants` と `compoundVariants` をゼロランタイムで AST 畳み込み・`createKiku()`・`@layer kiku.role.variant` CSS・`static-check`・`doctor`・`diff` まで一貫サポートします。
- **CSS `@scope` 分離 ＆ マルチプラットフォーム出力。** `kiku compile --scope ".kiku-app"` / `kiku export --format css --scope ".kiku-app"`（および Vite / PostCSS / Next.js プラグインの `scope` オプション）により、レガシー DOM にスタイルを漏らさず段階移行できます。
- **ゼロフレームワーク標準 Web Components 12 種（`@sakimyto/kiku/elements`）＆グローバル CSS 基盤。** SSR 安全な `defineKikuElements()` または `KIKU_ELEMENTS_RUNTIME_SCRIPT` / `kiku bundle` により、Light-DOM の `<kiku-dialog>`, `<kiku-alert-dialog>`, `<kiku-popover>`, `<kiku-tabs>`, `<kiku-menu>`, `<kiku-accordion>`, `<kiku-toast>`, `<kiku-switch>`, `<kiku-tooltip>`, `<kiku-drawer>`, `<kiku-select>`, `<kiku-combobox>` が HTML / Astro / Vue / Svelte / HTMX / React でそのまま動作します。さらに RTL/i18n 論理プロパティ、CSS Subgrid、Scroll Snap、`has-[...]`、`2xl:` と `@media (forced-colors: active)` 規約を出力します。
- **契約差分ガード（`kiku diff`）・導入分析（`kiku analyze`）・AI ルール自動生成（`--ai`）。** `kiku diff <before> <after> --fail-on-breaking` でトークン削除・レイヤー順入替・テーマ別コントラスト悪化を PR CI で阻止し、`kiku analyze` でロール採用率・未使用トークン・7 レイヤー別 CSS バイト数を計測できます。`kiku init --ai` や `kiku context --format cursor|claude|agents|copilot`、MCP `kiku://contract/rules` から各 AI エージェント向けルールを即座に出力できます。
- **Node.js / Bun 両対応・W3C DTCG 相互運用・マルチテーマ。** `dist/` の ESM JS と `.d.ts` を出力し（`dist/` は JS 41 ファイルと型宣言 41 ファイル、npm パッケージは全87ファイル。宣言マップは同梱しません）、Node.js（`>=20`）と Bun の両方で動作します。静的検査・`import`・`bundle`・`palette`・`fmt`・`lsp`・`theme`・型生成・差分検証・Playground・`report-html`・`lift`・`primitives`・`elements`・各プラグイン（Vite / esbuild / PostCSS / Next）はブラウザ依存ゼロで動作し、`playwright-core` は `@sakimyto/kiku/oracle` / `verify` 時のみ遅延ロードします。
- **ゼロサーバー Playwright 検証済みプレイグラウンド・AA プリセット・`kiku doctor`。** `kiku playground` でコントラストマトリクス＋プリミティブ体験 HTML（自身が `kiku verify` 0 エラー合格）を生成し、`kiku init --preset minimal|editorial|industrial --ci --mcp --ai` と `kiku doctor` で即座に検証環境を整えられます。
- **直交 7 `@layer` カスケード（`@layer kiku.*`）。** ロール層（`kiku.role.base`, `kiku.role.variant`）と配置層（`kiku.layout`）が互いに素な CSS プロパティを所有します。Contract Lock が上書きをコンパイル時に拒否するため、`tailwind-merge` や `cva` が不要になります。
- **厳格型チェック付き `createKiku()`・`kiku typegen`・実用 CSS コンパイラ。** `defineContract` + `createKiku()` および `kiku typegen` により、未定義ロール・不正バリアント値を TypeScript コンパイル時に検出します。`kiku-native`（`--minify` 対応）は Grid（`grid-cols-[...]`、`grid-rows-*`）、`@container` / `@md:`、`@starting-style`（`starting:`）、`dark:`、`space-y-*` / `divide-y`、分数・画面サイズ（`w-1/2`, `h-dvh`, `w-[calc(...)]`）、`peer-focus:`、`group-hover:`、`first:`/`last:`/`even:`/`odd:`、`line-clamp-*`、`backdrop-blur-*` を出力しつつ、契約外の色ベタ書き（`bg-[#...]`）と生 `z-[...]` はブロックします。
- **多フレームワーク横断検査と CI ネイティブ出力（SARIF 2.1.0 / `--fix`）。** `.tsx` / `.jsx` に加え、`.html` / `.htm` / `.astro` / `.svelte` / `.vue` テンプレートのコントラスト・重なり順・親 `overflow` を同一エンジンで検査し、`--format json|pretty|sarif` と安全な自動修復（`kiku check --fix`）を提供します。
- **既存コード移行支援（`kiku lift`）。** 既存の `cva()` 定義を `kiku.contract.ts` 向けレシピへ抽出し、冗長なボタン/入力クラス列を `kiku()` 呼び出しへ自動昇格します（移行 fixture でクラス数 `72.7%` 削減）。
- **契約統合 UI プリミティブ 14 種と HTML/React アダプタ（`@sakimyto/kiku/primitives`）。** `buttonAttrs`、`fieldAttrs`、`dialogAttrs`、`alertDialogAttrs`、`popoverAttrs`、`tabsAttrs`、`menuAttrs`、`accordionAttrs`、`toastAttrs`、`switchAttrs`、`tooltipAttrs`、`drawerAttrs`、`selectAttrs`、`comboboxAttrs`、変換ヘルパー（`toHtmlAttrs`, `toReactProps`）、およびゼロ依存ランタイム `KIKU_PRIMITIVES_RUNTIME_SCRIPT` を同梱します。
- **ゼロテスト動的状態オラクル（`kiku verify`）。** Base UI、Radix UI、Ark/Zag、ネイティブ `<dialog>`・`[popover]`・`[commandfor]` を自動検出し、375px / 1280px で開閉・Tab・Arrow・Escape 遷移を巡回して見切れ・重なり・遮蔽・フォーカス漏れ・コントラスト違反を検出します。
- **AI 修復収束と反ハック。** OKLCH 契約トークン逆引き候補、前回比 `delta` 差分（`fixed`, `remaining`, `newlyIntroduced`）、MCP Resource `kiku://contract/compact`、および属性削除や ignore 増加を止める `ANTI_HACK_REGRESSION` を内蔵しています。
- **AI スロップ 5 規約。** オプトイン `aesthetics` 契約でカード入れ子上限（2 段）、主 CTA 過多、平板見出し、過長本文（75ch 超）、キーボード操作不能を検出します。

## クイックスタート

既存プロジェクトに導入する場合（Node.js 20以上）。

```bash
npm install @sakimyto/kiku
npx @sakimyto/kiku --version
```

ソースから開発・検証する場合。

```bash
bun install
bun run build
bun run typecheck
bun test
bun run bench
bun run bench:repair
```

`kiku verify`（`--routes` を含む）と `kiku audit` の終了コードは、検査が完了しエラーがなければ `0`、エラーが確定したら `1`、引数の誤りや実行時エラーは `2`、エラーが未確定で検査が未完了なら `3` です。オラクルのJSONでは、各レポートの `summary.passed` と `partial` をあわせて確認してください。

## 実測結果

表は過去の実装フェーズでの実測値です。v2.0.0 の性能を保証するものではありません。

| 指標 | 実測値 / 検証済み結果 | 目標 | 判定 |
|---|---|---|---|
| ランタイムバグ検出率（`broken-app`） | `13 / 13` 種別（`100%`） | `9 / 10` 以上 | PASS |
| 静的検査検出種別（TSX + HTML/Vue/Svelte/Astro + 12 `<kiku-*>`） | `9` 種別（+ 透過文字合成・流体 `clamp()`・`compoundVariants`・テンプレート・マルチテーマ） | 網羅 | PASS |
| 偽陽性率（`clean-app`） | `0.00%`（error `0` / warn `0`） | `5%` 未満 | PASS |
| レイテンシ目標（静的 / 全画面 / 単体プローブ / 50行表） | 静的 `0.74ms`、verify `279.42ms`、単体 `121.78ms`、50行表 `205.91ms` | `200ms` / `2,000ms` / `500ms` | PASS |
| 50 行テーブル画面（`table50`） | 代表 `2` 件抽出、50 行目見切れ検出 | `2,000ms` 未満 | PASS |
| `kiku-native` 全量 CSS サイズ | `15,885 bytes`（role `40` 含む 12 種 `<kiku-*>` 既定 / layout `13` ルール。`--tree-shake` で単体利用時 45% 超削減） | 軽量 | PASS |
| ゼロ Tailwind ショーケース（`@sakimyto/kiku/primitives` + `kiku-native`） | `17,571 bytes` CSS、widget `5` 件、error `0` / warn `0` | 合格 | PASS |
| Phase 11 `v1.0.0`（`@property`・流体 `clamp()`・CDN バンドル＋SRI・Tailwind v3 AST インポート・12 要素） | `@property`・流体 `clamp()`、`kiku bundle` 単体 Chromium 合格（error `0`）、非実行 AST での `tailwind.config.ts` 移行、`<kiku-combobox>`・`<kiku-alert-dialog>` Chromium 合格 | 合格 | PASS |
| Phase 10 RC（`treeShake`・`@sakimyto/kiku/esbuild`・JSX型・`import`・`--report-html`・`doctor --strict`） | Layer-2 tree-shaking＋`gzipBytes`、`Bun.build` の `virtual:kiku.css` 実動作、`<kiku-*>` JSX `tsc` 通過、Figma/CSS/Tailwind 往復取り込み、HTML 監査レポート自己検証（error `0`/warn `0`） | 合格 | PASS |
| パレット生成・整形・要素検証（`phase9`） | AA/AAA OKLCH 自動合成、`kiku fmt`＋LSP整形、Figma/css-vars、`<kiku-drawer>`・`<kiku-select>` Chromium 合格 | 合格 | PASS |
| LSP・`@sakimyto/kiku/theme`・複数ルート＆予算検証（`phase8`） | `kiku lsp` stdio/quickfix、Chromium zero-FOUC 切替、`--routes` SARIF・`analyze` 予算確認済み | 合格 | PASS |
| Web Components ＆ `@scope` 分離検証（`@sakimyto/kiku/elements`） | 全要素 + RTL カード + `@scope (.kiku-app)` 隔離を Chromium 実測（error `0` / warn `0`） | 合格 | PASS |
| `kiku lift` クラス数削減率 | `72.7%`（`11` クラスから `3` クラス） | 削減 | PASS |
| 圧縮契約（`kiku://contract/compact`） | `598 chars`（推定 `150` tokens） | `300` tokens 以下 | PASS |
| 診断レポート（13 種別フル検出時） | 推定 `1,922` tokens（`7,911` bytes） | `2,000` tokens 以下 | PASS |
| 閉ループ修復収束（`bench:repair`） | 静的 `18 -> 14`（`3` 件自動修復・反ハック `0`）／動的 `9 -> 0`（`1` 回修正で収束、累計 `1,378` tokens・新規悪化 `0`） | 収束 | PASS |
| 副作用安全（`probe-only`） | 初期 GraphQL `POST` 通過、プローブ中 `POST` 遮断 | 両立 | PASS |
| 反ハック耐性 | 静的 `4` 件・動的 `3` 件の回避を阻止 | 抜け道 `0` | PASS |

未計測範囲：実際の npm 公開（レジストリ配布）および実運用アプリ上での複数 AI LLM 試行による修復ターン比較実験。

## ドキュメント

- [docs/getting-started.md](docs/getting-started.md)
- [docs/migration-from-tailwind.md](docs/migration-from-tailwind.md)
- [CHANGELOG.md](CHANGELOG.md)
- [docs/concept-and-design.md](docs/concept-and-design.md)
