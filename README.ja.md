<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/kiku-mark-dark.svg" />
    <img src="assets/kiku-mark-oribe.svg" alt="kiku" width="56" height="56" />
  </picture>
</p>

# kiku (規矩)

**Zero-test live UI state oracle & design-contract checker for Tailwind CSS and AI-built interfaces.**

Tailwind や既存のコンポーネントはそのまま。ソース上の不具合は `kiku check`、ブラウザで実際に起きる UI の不具合は `kiku verify` で調べます。組み込みの検査に手書きのテストケースは不要です。配色や部品の役割、操作状態のスタイルをチームのルールにしたいときは、デザイン契約を追加できます。

[English](README.md) · [無料 Web スタジオ](https://kiku.sakimyto.com/ja/studio/) · [20種のバグ体験 & 導入](https://kiku.sakimyto.com/ja/lab/) · [公式サイト・実測レポート](https://kiku.sakimyto.com/ja/) · [はじめ方](docs/getting-started.md) · [Tailwind との併用](docs/migration-from-tailwind.md)

## インストール不要でブラウザから無料で試す

ログイン不要・サーバー送信ゼロの 100% ブラウザ完結ツールを公開しています。

- **[無料 Web スタジオ（`kiku.sakimyto.com/ja/studio/`）](https://kiku.sakimyto.com/ja/studio/)** — HTML/JSX/Tailwind を貼って即診断＆1クリック修正（URL共有・AI修正プロンプトコピー対応）、ブランドカラー1色からの Light/Dark WCAG AA 保証パレット生成、CSS/DTCG/Figma トークン→`kiku.contract.ts`/Tailwind v4/DTCG/SwiftUI/Compose 変換、`localhost` やログイン後画面でも使える**実測ブックマークレット監査 HUD**。
- **[20種の AI 製 UI バグ体験 & 60秒導入ジェネレーター（`kiku.sakimyto.com/ja/lab/`）](https://kiku.sakimyto.com/ja/lab/)** — AI がよく踏む 20 種の UI バグを壊れた状態 ↔ 修正後で触って比較し、Next.js / Vite / Astro / Vue / Svelte × Claude Code / Codex / Cursor / GitHub Actions 向け設定を 1 クリック生成。

## 既存アプリで試す

GitHub から kiku を取得して Bun でビルドし、対象アプリのルートディレクトリからビルド済み CLI を実行してください（アプリの `kiku.contract.*`・`theme.css`・`tsconfig.json` を自動で読み込みます）。

```sh
git clone https://github.com/sakimyto/kiku.git
cd kiku
bun install --frozen-lockfile
bun run build
KIKU_CLI="$PWD/dist/cli.js"
cd /path/to/your-app
node "$KIKU_CLI" check src --format pretty
```

契約がなければ、競合するユーティリティや効果のない CSS などに絞って報告します。作業ディレクトリに `kiku.contract.ts` または `kiku.contract.json` を置くか、`--contract` や `--strict-policy` を指定すると、状態スタイルや生の z-index も検査します。

実行時検査では、起動済みの開発・検証環境を指定します。

```sh
bunx playwright-core install chromium
node "$KIKU_CLI" verify http://localhost:5173 --routes /,/settings --budget 3000 --report-html .kiku/verify.html
```

`--budget <ms>` は 1 ルートあたりの検査予算です。出力は JSON が既定で、端末向けの `--format pretty` とコードスキャン向けの `--format sarif` も使えます。操作可能な要素を実際に動かし、フォーカス、はみ出し、コントラスト、タップ領域などを測ります。

## 動作環境と CI

配布パッケージは Node.js 20 以上で動作します。CI では 8 脚マトリクス（Ubuntu Linux Node 20・22・24、macOS Node 20・24、Windows Node 20・22・24）で配布パッケージを検証し、Bun 1.4.5 で Ubuntu 全テストと macOS（macOS WebKit パリティ含む）・Windows 固有の回帰テストを実行、Ubuntu では Chromium・Firefox・WebKit の 3 エンジンも検証します。

## 実際のアプリでの検査

ネイティブのクラス抽出は `tsconfig.json` の `paths`・`baseUrl`・`extends` をたどってインポートを解決し、コンパイラは `bg-clip-*` の CSS を出力します。Vite・MCP・`compile --watch` は、契約が間接的に参照する CJS・ESM・TypeScript ファイルの変更も読み直します。

Oracle は画面幅ごとにウィジェットを探索し、モバイルでのみ表示されるドロワーも検査します。`--allow-redirects` を指定すると、遷移が落ち着いてから転送先を検査します。指摘が多いときは `fixHint` を単語の境界で短縮し、レポートを推定2,000トークン以内に収めます。SARIF のファイル URI は RFC 8089 に準拠します。

`bun run bench` では、仕込んだ実行時不具合13種類をすべて検出しました。正常なフィクスチャはエラー・警告ともに0件（誤検出率0%）、不具合を含むフィクスチャのレポートは推定1,964トークンでした。`bun run bench:repair` では1回の修復で実行時エラーが8件から0件になり、新たな実行時の指摘は0件でした。

## 公式 GitHub Action

`v0.1.0` タグと同じバージョンの npm パッケージの公開後、チェックアウトの後に次のステップを追加できます。結果は `kiku-results.sarif` と GitHub の Step Summary に出力されます。静的検査とブラウザ検査をまとめるには、先にアプリを起動し、`mode: audit` と `url` に起動先の URL を指定します。

```yaml
- uses: sakimyto/kiku@v0.1.0
  with:
    mode: check
```

## サンプル

- [Tailwind を使わないショーケース](examples/showcase-app)
- [Vite + React](examples/vite-react)
- [Next.js](examples/nextjs-app)
- [Tailwind 移行時の計算スタイル比較](examples/tailwind-migration-parity)

## CLI と公開 API

| コマンド | 用途 |
| --- | --- |
| `init` | デザイン契約のひな形を作る（`--ci`・`--mcp` で `.mcp.json` 生成・`--ai` 対応） |
| `add` | 100 種類のゼロ依存検証済みコンポーネントを出力する（`--format html\|react\|vue`・`--out`・`--list`・`--dry-run`・`--force`） |
| `check` | ソースを検査し、実行時検査への引き継ぎファイルを出す |
| `verify` | 起動済みの画面をブラウザで検査する（`--browser chromium\|firefox\|webkit`・`--allow-redirects`、HTTP 4xx/5xx は失敗） |
| `audit` | 静的検査と実行時検査をまとめる（`--browser`・`--format`・`--allow-redirects`・`--include-tests` 対応） |
| `compile` | 契約から CSS を生成する（`--backend kiku-native --audit [--strict]` で未解決経路を含め監査、`--compare-css` で計算スタイル差分検証） |
| `typegen` | 契約から TypeScript の型宣言を生成する |
| `context` | 人やコーディングエージェント向けに契約の要点を出す |
| `mcp` | 8 つの MCP ツール（`kiku_check`・`kiku_verify`・`kiku_audit`・`kiku_propose_fix`・`kiku_probe_widget`・`kiku_inspect_violation`・`kiku_find_component`・`kiku_generate_palette`）、契約リソース、オフライン検証済み 100 コンポーネントカタログ（`kiku://components`）を JSON-RPC 標準入出力で提供する |
| `doctor` | 実行環境と契約を診断する |
| `version` | インストール済みのバージョンを表示する |

終了コードは、`0` が成功、`1` が指摘ありまたは複数ルート検査で到達失敗あり、`2` が引数・実行環境などのエラー、`3` がエラー未検出のまま検査未完了です。指摘ありかつ未完了なら `1` が優先されます。複数ルートの JSON では、最上位と `summary` の両方に `partial` が入ります。未完了の JSON には `budget-exhausted` や `disabled-trigger-timeout` などの理由が `partialReasons` に入ります。

`check` と `audit` は既定で `*.test.*`、`*.spec.*`、`__tests__/` を除外します。含めるには `--include-tests` を指定します。`check`、`audit`、`compile`、`context`、`typegen`、`doctor`、MCP、Vite のテーマ探索は、明示したパス（CLI は `--theme <path>`、Vite は `themeCssPath`）、`./theme.css`、対象ディレクトリ（既定では `./src`）配下で `tailwindcss` をインポートする唯一の CSS の順です。候補が複数ある場合は `--theme` で指定してください。

公開エクスポートは `@sakimyto/kiku`（`.`、契約・静的検査・コンパイル・レポート）、`@sakimyto/kiku/ui`（`./ui`、クラスヘルパー）、`@sakimyto/kiku/vite`（`./vite`、Vite 連携）、`@sakimyto/kiku/oracle`（`./oracle`、実行時検査）の 4 つです。

ネイティブ CSS の `compile --backend kiku-native --audit --strict` は、クラスを特定できない箇所があれば理由を表示し、終了コード `1` を返します。診断行か直前の行に `// kiku-dynamic-ok` を書くと、その箇所を確認済みにできます。[診断の読み方](docs/getting-started.md#native-extraction-and-cli-diagnostics)

## kiku がしないこと

Tailwind v4 との併用が既定です。Tailwind、フレームワーク、コンポーネントライブラリ、業務ロジックのテストを置き換えません。Tailwind を使わない新規静的サイト向けの `kiku-native` は実験的です。アクセシビリティや全状態の網羅も保証しません。v0.1.0 は `check --fix` と `lift` によるソース書き換えを無効にしています。

[MIT ライセンス](LICENSE) · [変更履歴](CHANGELOG.md)

## リファレンスデザインシステムと公式サイト

[Kiku Reference](design-system/) は公式サイトが使う MIT・Tailwind 不使用のデザインシステムです。**全 100 検証済みコンポーネント**（**Zero-JS 標準 HTML/CSS 65 種** ＋ **オプトイン 0 依存 JS 拡張 35 種**）と **明暗 1,414 通りのコントラスト検査**を同梱しています。npm がなくても [スターター](design-system/starter/) をそのまま開け、AI 向けには全 100 種の検証済み HTML スニペットを `kiku mcp`（`kiku://components`）および [`https://kiku.sakimyto.com/data/components.json`](https://kiku.sakimyto.com/data/components.json) で公開しています。`kiku compile src --backend kiku-native --theme ... --audit` で抽出した候補クラスのルール出力可否を監査し、`--compare-css <baseline.css> --compare-url <url>`（`--browser chromium|firefox|webkit`・`--compare-report-html` 対応）で `::before`/`::after` を含む計算済みスタイル差分も検証できます。検査範囲は [自己検証レポート](https://kiku.sakimyto.com/ja/report/) を参照してください。
