<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/kiku-mark-dark.svg" />
    <img src="assets/kiku-mark-oribe.svg" alt="kiku" width="56" height="56" />
  </picture>
</p>

# kiku: Zero-test UI State Oracle × Design Contract

[![npm version](https://img.shields.io/npm/v/@sakimyto/kiku)](https://www.npmjs.com/package/@sakimyto/kiku) [![MIT license](https://img.shields.io/badge/license-MIT-green)](LICENSE) [![Node.js >=20](https://img.shields.io/badge/node-%3E%3D20-green)](package.json) [![CI](https://github.com/sakimyto/kiku/actions/workflows/ci.yml/badge.svg)](https://github.com/sakimyto/kiku/actions/workflows/ci.yml)

**Tab を押すと、購入ボタンが固定バーの裏に隠れる。** kiku は実際のブラウザでキーを押し、ボタンを覆う要素を示します。CSS を直して再実行すると、`delta` で修正結果を 1 ターンで確認できます。

**導入初日から設定ゼロで使えます。** `kiku verify`・`kiku init --harness`・`kiku mcp` は、素の HTML・Tailwind CSS・shadcn・React・Vue・Next.js・Astro の動作中アプリをそのまま検査します。手書きのテストも Tailwind の変更も不要です。モーダル、メニュー、フォーム、ダークモードを実ブラウザで操作し、フォーカス抜け・隠れ・見切れ・文字コントラスト不足を検出し、対応情報がある場合はソース位置まで示します。

**任意のデザイン契約（Design Contract）と連携できます。** 既存の Tailwind v4 `@theme`、CSS カスタムプロパティ、`DESIGN.md`、`kiku.contract.ts` を読み込むと、プロジェクト固有のレイヤー・トークン規則を検査し、`delta` で検証できる決定論的なトークン修正候補を返します。CSS 生成（`compile`）や部品コピー（`add`）は互換維持のため凍結した補助機能であり、Tailwind の置き換えは不要です。

[2 ルートの実測ベンチマーク](#なぜ-ui-状態オラクルか実測ベンチマーク)では、MCP の呼び出し 1 回で仕込んだ不具合 10 件をすべて検出し、正常対照（Clean Twin）の誤検出率は 0% でした。1 回の修正後に `delta` で指摘が 11 件から 0 件に減ったことを確認しました。

[English](README.md) · [無料 Web スタジオ](https://kiku.sakimyto.com/ja/studio/) · [20種のバグ体験 & 導入](https://kiku.sakimyto.com/ja/lab/) · [公式サイト・実測レポート](https://kiku.sakimyto.com/ja/) · [はじめ方](docs/getting-started.md) · [Tailwind との併用](docs/migration-from-tailwind.md)

## クイックスタート（30 秒）

Node.js 20 以降で、アプリを用意せずにデモを実行できます。Chromium の初回ダウンロードには時間がかかる場合があります。

```sh
npx -y -p @sakimyto/kiku -p playwright-core -c "playwright-core install chromium && kiku demo"
```

[Tab でモーダルの外にフォーカスが抜ける例](https://kiku.sakimyto.com/ja/lab/#bug=focus-escape)をブラウザで試せます。kiku と Chromium の導入後は `npx kiku demo` で手元でも再現できます。ボタン名を変えても `FOCUS_TRAP_ESCAPE` は残ります。Tab と Shift+Tab の移動をモーダル内に収めると、指摘は 1 → 1 → 0 件と変わります。

### 手元のアプリを検査する

Node.js 20 以降で、操作しても安全な開発用アプリを起動します。次の URL は手元のものに置き換えてください。

```sh
npm install -D @sakimyto/kiku playwright-core
npx playwright-core install chromium
npx kiku verify http://localhost:3000 --format pretty --block-mutations always
```

開発サーバーの起動と同一オリジンの巡回をまとめて実行する場合は、サーバーを停止した状態で次のコマンドを使います。

```sh
npx kiku verify http://localhost:3000 --cmd "npm run dev" --crawl --block-mutations always
```

`verify` はボタンを押し、フォームも操作します。書き込みを抑えるオプションを使っても、データを変更する GET などは防げません。[検証用アカウントと使い捨てのデータ](SECURITY.md)を使ってください。終了コード 1 は指摘または検査失敗、2 は実行エラー、3 は検査未完了を表します。

## AI コーディングエージェントに接続する（MCP・Skill）

使っているクライアントを 1 つ選びます。ブラウザ検査の前に `npx -y playwright-core install chromium` を一度実行してください。設定ファイルがある場合は `kiku` の項目を追記します。

**Claude Code**

```sh
claude mcp add kiku -- npx -y -p @sakimyto/kiku -p playwright-core kiku mcp
```

**Codex CLI**

```sh
codex mcp add kiku -- npx -y -p @sakimyto/kiku -p playwright-core kiku mcp
```

**Cursor** (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "kiku": { "command": "npx", "args": ["-y", "-p", "@sakimyto/kiku", "-p", "playwright-core", "kiku", "mcp"] }
  }
}
```

**VS Code** (`.vscode/mcp.json`)

```json
{
  "servers": {
    "kiku": { "type": "stdio", "command": "npx", "args": ["-y", "-p", "@sakimyto/kiku", "-p", "playwright-core", "kiku", "mcp"] }
  }
}
```

npm パッケージには [Agent Skill](skills/kiku/SKILL.md) が同梱されています。エージェントに「手元の検証用アプリで `kiku_verify` を実行し、指摘されたフォーカスの問題を直してから同じ検査を繰り返し、`delta` を確認して」と依頼できます。

### AI エージェント用検証ハーネス（`init --harness` / `hook`）

`init --harness` は Claude Code・Cursor・Codex CLI に検証フックを設定し、`--contract` を指定するとデザイン契約も作成します。
Codex CLI では `/hooks` または `[features]` の `hooks = true` でフックを有効にしてください。
再実行時はクライアントごとに既存の URL を保持します。新規設定時は開発スクリプトとフレームワークの既定値から URL を判定します。
ポートやプロトコルが不明な場合は `--url` で指定してください。`--no-url` でブラウザ検査を無効にできます。
サーバー停止中や Chromium 未導入時も静的検査は実行し、ブラウザ検査を再開する方法を表示します。

```sh
npx @sakimyto/kiku init --harness
npx @sakimyto/kiku init --harness claude --url http://localhost:3100
```

## なぜ UI 状態オラクルか（実測ベンチマーク）

2 ルート構成・計 10 件のバグ（クリック後・ダークモード・スクロール・空送信・グラデーションのピクセルコントラスト等 9 件＋初期 DOM 1 件）と誤検出ゼロ確認用の正常対照ページを使い、[`588f695`](https://github.com/sakimyto/kiku/blob/588f6953721ceb371aeeedc6682e98c10293fb4f/scripts/moat-benchmark.ts) で `bun run bench:moat` を実行しました。

| 方式 | ツール呼出回数 | 検出数（10件中） | 正常対照の誤検出 | LLM 消費トークン |
| --- | --- | --- | --- | --- |
| **初期 DOM 静的リンター** | `2` 回 | **`1 / 10`（`10%`）** — 操作後・別ルート 9 件を見逃し | `0` 件 | 静的解析のみ |
| **汎用ブラウザ MCP 反復**（ARIA + PNG 画像） | `40` 回 | 目視 / LLM 推測依存（コントラスト・見切れ数値判定なし） | — | **`12,566` トークン**（ARIA 文字 `4,916` ＋ PNG 10 枚推定 `7,650`） |
| **`kiku_verify` MCP**（`crawl: true`・テスト記述ゼロ） | **`1` 回**（**40 分の 1**） | **`10 / 10`（`100%`）** 2 ルート自動巡回検出 | **`0` 件（`0.0%`）** | **`2,095` トークン**（ARIA 文字単体比 `2.3 分の 1`、画像込み比 **`6.0 分の 1`**）＋ 1 ターン `delta`（`11 -> 0`） |

トークン数は画像 1 枚を 765 トークン、文字列の UTF-16 コード単位 4 つを 1 トークンとした概算です。今回の ARIA スナップショットは `19,664` バイト、kiku の JSON-RPC 応答は `8,378` バイトでした。計測時間の桁数などで応答サイズは変動します。

## 無料 Web スタジオと 20 種の AI 生成 UI バグ図鑑

インストールもログインも不要です。入力内容はブラウザ内で処理します。

- [無料 Web スタジオ](https://kiku.sakimyto.com/ja/studio/)に HTML、JSX、Tailwind を貼り付けて検査できます。修正指示をコピーしたり、ブックマークレットで手元の画面を調べたりできます。
- [20 種の UI バグ図鑑](https://kiku.sakimyto.com/ja/lab/)で修正前後の操作を比較し、開発環境に合わせた設定ファイルを生成できます。

## アプリがなくても試せる CSS の例

[css-focus.mjs](examples/css-focus.mjs) を空の作業ディレクトリに保存し、そこで実行します。サンプルは手元の一時サーバーで同じ画面を 3 回開きます。

```sh
npm install --ignore-scripts @sakimyto/kiku@0.1.18 playwright-core@1.65.2
npx playwright-core install chromium
node css-focus.mjs
```

1. Tab で高さ 72px のバーが現れ、`#checkout` が隠れます。検出コードは `FOCUS_OBSCURED` です。
2. 枠線を太くしてもバーは残るので、同じ ID が `remaining` に残ります。
3. `main` の上にバーの高さと 12px の余白を確保すると、その ID は `fixed` に移り、`newlyIntroduced` は空になります。

[判定条件と検証範囲](docs/css-focus.md) · [利用手順](docs/getting-started.md) · [公開前の確認項目](docs/launch-checks.md)

## ソースの検査と複数ルートの巡回

対象アプリのルートディレクトリから `@sakimyto/kiku` を導入するか `npx` で直接実行してください（アプリの `kiku.contract.*`・`theme.css`・`tsconfig.json` を自動で読み込みます）。

```sh
npx kiku check src --format pretty
```

GitHub から取得して Bun でローカルビルドすることもできます。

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

実行時検査では、起動済みの環境を指定するほか、`--cmd` で開発サーバーの自動起動・終了を任せ、`--crawl` で同一オリジン内のリンクを追加ロードなしで自動巡回できます。

```sh
npx playwright-core install chromium
npx kiku verify http://localhost:5173 --cmd "npm run dev" --block-mutations always --crawl --max-routes 12 --budget 3000 --screenshots-dir .kiku/shots --report-html .kiku/verify.html
```

`--budget <ms>` は 1 ルートあたりの検査予算です。出力は JSON が既定で、端末向けの `--format pretty` とコードスキャン向けの `--format sarif` も使えます。操作可能な要素を実際に動かし、フォーカス、はみ出し、コントラスト、タップ領域などを測ります。

### 既存の CSS でダークモードのカートを再検査する

このソースからビルドした `KIKU_CLI` に、テーマを定義した CSS を渡します。`verify` でのデザイン入力は未リリースです。

```sh
node "$KIKU_CLI" verify http://127.0.0.1:5173/cart --theme src/app.css --viewports 1280x800,375x812 --manifest .kiku/manifest.json --block-mutations always --format compact
```

`steps` にクリックと `theme:dark` が並ぶ指摘を探します。`fix.token` が `var(--foreground)` なら、該当する文字の色にその値を指定し、同じコマンドを再実行します。`delta.fixed` に元の ID があるか、新たな指摘が出ていないかを確認してください。パネルが再び開かなければ修正の確認は保留です。[候補の選び方と再検査の手順](docs/migration-from-tailwind.md#recheck-contrast-across-themes)

## 動作環境と CI

配布パッケージは Node.js 20 以上で動作します。CI では 8 脚マトリクス（Ubuntu Linux Node 20・22・24、macOS Node 20・24、Windows Node 20・22・24）で配布パッケージを検証し、Bun 1.4.5 で Ubuntu 全テストと macOS（macOS WebKit パリティ含む）・Windows 固有の回帰テストを実行、Ubuntu では Chromium・Firefox・WebKit の 3 エンジンも検証します。

## 実際のアプリでの検査

ネイティブのクラス抽出は `tsconfig.json` の `paths`・`baseUrl`・`extends` をたどってインポートを解決し、コンパイラは `bg-clip-*` の CSS を出力します。Vite・MCP・`compile --watch` は、契約が間接的に参照する CJS・ESM・TypeScript ファイルの変更も読み直します。

Oracle は画面幅ごとにウィジェットを探索し、モバイルでのみ表示されるドロワーも検査します。ボタンに `aria-haspopup` がなくても、操作後に `aria-controls` が指すパネルを確認します。モーダルダイアログなら、開いた直後にフォーカスが移るか、Shift+Tab と Tab で外に抜けないかを調べます。`summary` から移動する場合も含めて、`bun test tests/controlled-modal.test.ts` で[回帰テスト](tests/controlled-modal.test.ts)を実行できます。

`--allow-redirects` を指定すると、遷移が落ち着いてから転送先を検査します。指摘が多いときは `fixHint` を単語の境界で短縮し、レポートを推定2,000トークン以内に収めます。SARIF のファイル URI は RFC 8089 に準拠します。

`bun run bench` では仕込んだ実行時不具合13種類をすべて検出し、正常フィクスチャでの誤検出率は0%（`skippedComplexBackgroundCount: 0`）でした。`bun run bench:repair` では1回の修復で実行時エラーが12件から0件へ収束し、`bun run bench:corpus` では6つの実フレームワーク構成（**React 19 + Radix + Vite `.map`**、**Next.js App Router + ガラスモーフィズム**、**Vue 3 SFC 3ステップ `Tabs -> Modal -> Popover`**、**Astro + グラデーション + 200%文字ズーム**、**Svelte 5 + フォーム検証 + `:hover`**、**Lit/Shoelace open Shadow DOM**）の正常フィクスチャで **誤検出 0.0%・仕込みバグ 100% 検出** を検証しています。

### 完走した検査の比較

途中終了した検査は `delta` を返さず、前回の完走結果を上書きしません。巡回全体の `delta` は、全ルートを過去の完走結果と比較できた場合にだけ返します。ダイアログのフォーカス、メニューの矢印移動、Escape 操作で失敗した場合は、同じブラウザ・画面幅・ボタン・パネルで再確認します。再確認できないときは `modal-recheck-incomplete` または `overlay-recheck-incomplete` を返し、前の結果を維持します。同じ画面幅の組み合わせで検査すると、一部の幅だけ直っても指摘の ID は変わりません。`viewport` には問題が残る幅を表示します。ブラウザ、画面幅の組み合わせ、URL のフラグメントなどの検査条件ごとに比較基準を保存します。初めての条件や、検査条件の記録がない旧版からの更新時は、最初の完走結果が基準になります。元の条件に戻ると、その条件で最後に完走した結果と比較します。出力上限で未解決の指摘が隠れた場合も `delta-truncated` を返し、修正済みとは判定しません。

開発者向けの日次点検と改善の進め方は [運用手順](.loop/kiku-daily.md) を参照してください。

`bun --no-env-file run scripts/audit/daily-loop.ts inspect` で、日次処理を起動せずに記録時点の CI 状態と引き継ぎを確認できます。日次処理は対象コミットと、機密検査・ファイル別テスト件数・ベンチマークの実測結果を照合します。`bun test tests/daily-loop.test.ts` で [重複起動や中断時の判定](tests/daily-loop.test.ts)を検証できます。

メニューの Escape 復帰を直す実験は `bun run bench:menu-repair` で再現できます。`--live` を付けると、現行・短縮の各返答でソースを 1 回編集できます。[測定条件と結果](docs/concept-and-design.md#menu-repair-experiment)

MCP で同じ画面を再検証するときは、`kiku_verify` または `kiku_probe_widget` に `format: "compact"` を指定します。返った指摘と `receipt` を保存し、次の同じ呼び出しの `ifMatch` にその値を渡します。毎回ブラウザを動かし、本文が `same`（構造化結果は `{"same":true}`）なら、残っている不具合も含めて前回の判定を引き継げます。変化時は新しい結果、未完了時は理由が返ります。`delta.remaining` と `delta.newlyIntroduced` の `"all"` はその返答にある全指摘の ID を表します。修正方法だけが必要なときは `kiku_inspect_violation` に違反 ID と `detail: "fixHint"` を渡します。実行時間・フォーカス復帰時間の数値は既定の詳細形式で取得できます。[測定条件](docs/concept-and-design.md#compact-mcp-recheck)

同じ MCP セッションで繰り返す場合は、最初の短縮リクエストに `remember: true` を付けます。次回は同じツールに `{"recheck":"返された値"}` だけを渡すと、保存した URL・ルート・条件でブラウザを再実行します。途中で同じ URL を別途検査しても、保存したハンドルの結果を基準に `delta` を計算します。ルートを明示した場合は、同じ URL への複数の訪問を順番に区別します。クロールでは URL ごとに照合し、新しく見つけたページは初回として検査します。失敗した操作を再現できなければ未完了として返します。変化したら新しい結果の値を使い、未完了なら前の値で再試行できます。セッション内で直近 64 件を保持します。サーバー再起動や 64 件の枠から外れた後は元のリクエストで登録し直します。[6 画面での実測](docs/concept-and-design.md#remembered-mcp-recheck)

**1 画面や 1 部品の不具合を順に直すとき**は、`kiku_verify` に `{"url":"http://127.0.0.1:5173/cart","blockMutations":"always","format":"changes"}` を渡します。特定のボタンを調べるなら、`kiku_probe_widget` に `{"url":"http://127.0.0.1:5173/cart","triggerSelector":"#account","format":"changes"}` を渡します。初回の `findings` を ID ごとに保存し、修正するたびに同じツールへ `{"recheck":"返された値"}` だけを送ります。毎回ブラウザで画面を開き直します。

- `same` なら未解決の指摘も含めて前回の結果を引き継ぎます。`incomplete` なら保存内容を変えずに再試行します。`findings` が返ったら結果を丸ごと置き換えます。
- 差分が返ったら、`base` が保存した値と一致することを確認し、`removed` の ID を削除して `upsert` を ID ごとに追加・置換します。新しい `recheck` と検査情報も保存します。`errors` と `warnings` は未解決の総数です。同じ ID でも問題が残る画面幅や発生元が変わることがあります。

`bun run bench:finding-changes` で [8 件を順に直し、差分から復元した指摘を毎回通常形式と照合する実験](docs/concept-and-design.md#finding-changes)を再現できます。

複数画面を順に修正するには、`kiku_verify` に `{"url":"http://localhost:3000","routes":["/","/settings"],"format":"changes"}` を渡します。`crawl: true` でも使えます。最初の完全な結果を保存し、更新用のコピーを作ります。次回は `{"recheck":"返された値"}` だけで全画面を再検査し、呼び出しに使った値に対応するコピーを更新します。

- `same` と `incomplete` では前の完全な結果とハンドルを保持します。未完了なら再試行します。
- 完全な `routes` が返ったら両方を更新します。`changedRoutes` では `base` と呼び出し時の値の一致を確認し、指摘が消えた画面も含めて該当する `scope` を丸ごと置き換えます。
- `restored: [0]` は先頭の画面を初回の正常な記録に戻す指示です。番号は 0 から始まります。列挙された画面の指摘はすべて解消済みで、`errors` と `warnings` は全画面に残る件数です。警告が 0 件なら `warnings` を省きます。

新しい `recheck` が返るたびに保存します。`bun run bench:corpus-recheck` で [6 画面の修正実験](docs/concept-and-design.md#changed-routes)を再現できます。

`bun run bench:menu-previews` は公開済みの React Spectrum の変更を Storybook と PR のドキュメント画面で再検証します（ネットワーク接続が必要です）。[対象と結果](docs/concept-and-design.md#menu-preview-experiment)

縦向きの ARIA メニューでは、`kiku verify` は表示中の有効な項目（`menuitem`、`menuitemcheckbox`、`menuitemradio`）が 2 つ以上あれば ArrowDown を押し、移動しなければ ArrowUp も試します。[実ブラウザのテスト](tests/cross-engine.test.ts)

Escape で閉じた後もチェックが残る想定のプレビューで、`kiku probe-menu <preview-url> --target "#show"` を実行できます。未選択の 1 項目をチェックし、ArrowDown、閉じる、再度開く、の順に操作します。独立したセッションで Tab と Escape を比較し、JSON で保持 `retained`（終了 0）、消失 `lost` と消えた項目名（1）、判定不能 `inconclusive`（2）を返します。再表示時と 500 ms 後の値が食い違う場合や、Tab でも選択が戻る場合は判定不能です。Chromium を使い、観測時間は両セッション合計で既定 15 秒（`--budget <ms>`）です。

プレビューでクリック後の寸法を確認するには `kiku probe-size` を使います。既定では指定した枠の幅と高さが変わらないことを検査します。`--min-height` を指定すると、操作後に初めて現れる要素にも高さの下限を設定できます。

```sh
kiku probe-size "$PREVIEW" --target '#copy' --observe '#copy-card'
kiku probe-size "$PREVIEW" --target '#convert-tab' --observe '#editor' --min-height 240 --viewport 320x900
```

ボタンと枠をそれぞれ一意の CSS セレクターで指定します。Chromium で枠の出現、ボタンの ARIA 真偽値の切替、またはボタンを含む枠内の通知文の変化を確認します。結果は JSON で、合格 `met`（終了 0）、違反 `violated`（1）、判定不能 `inconclusive`（2）です。クリックの効果を確認できない場合や、その後 500 ms の観測中に寸法や状態が変わる場合は判定を保留します。既定は 1280×800、`--budget 5000` ms です。Git 履歴のある環境なら `bun run bench:size-history` で [実際の修正 2 件をローカルで再現](docs/concept-and-design.md#size-history)できます。

部品の単体検証では、代表を抽出する前に指定ボタンを選びます。閉じた後のフォーカス復帰は実際の Escape 入力から最大 500 ms、ルートの予算内で観測します。復帰を確認できたときは最長の実測値を `summary.maxFocusReturnMs` に記録します。単体検証では指定部品の値です。期限までに復帰せず、Escape で登録したタイマーやその中で登録したタイマーが残っている場合は判定を保留します。観測未完了は `focus-return-timeout` として返し、直前の完了時の基準を保って `delta` を抑止します。

`--report-html` と `--format sarif` は各指摘を **WCAG 2.2（Level A / AA）**・**EU 欧州アクセシビリティ法 EN 301 549**・**JIS X 8341-3:2016** の条項へ対応付け、HTML レポートから **AI 修正プロンプト 1クリックコピー**・**適合 CSV 出力**・**Verified by Kiku バッジ** を利用できます。

## 公式 GitHub Action

**PR でキーボード操作の修正を確認する**には、[修正前後の比較手順](docs/action-review.md) を使います。`verify --before-url` で 2 つのローカル環境を比較するか、修正前の操作を保存して後から再検証できます。操作対象が消えた場合は判定を保留します。以下のタグ付きの例は静的検査用です。

チェックアウトの後に次のステップを追加します。結果は `kiku-results.sarif` と GitHub の Step Summary に出力されます。静的検査とブラウザ検査をまとめるには、先にアプリを起動し、`mode: audit` と `url` に起動先の URL を指定します。

```yaml
- uses: sakimyto/kiku@v0.1.18
  with:
    mode: check
```

起動済みのテスト用アプリを変更操作の遮断付きで巡回する例です。

```yaml
- uses: sakimyto/kiku@v0.1.18
  with:
    mode: verify
    url: http://127.0.0.1:3000
    crawl: "true"
    max-routes: "12"
    block-mutations: always
```

`verify` と `audit` で `crawl: "true"` を指定すると、正の整数の `max-routes` で巡回数を制限できます。`block-mutations` は `verify` 専用で、`probe-only` または `always` を指定できます。

## デモとフィードバック

どちらのデモも npm の最新安定版を使います。`npx -y @sakimyto/kiku@latest --version` でバージョンを確認できます。

### 公開デモでフォーカスの不具合を見つける

Node.js 20 以上を使い、空のディレクトリから実行してください。1行目で Chromium を導入し、2行目で kiku の公開デモに用意したダイアログの不具合を検査します。

```sh
npx -y playwright-core@1.65.2 install chromium
npx -y --package=@sakimyto/kiku@latest --package=playwright-core@1.65.2 kiku verify https://kiku.sakimyto.com/demo-broken --block-mutations always --budget 6000 --format pretty
```

Tab でフォーカスがダイアログの背後に移り、`FOCUS_TRAP_ESCAPE` が表示されます。エラーを検出するため終了コードは 1 です。

リポジトリで `bun run bench:upstream` を実行すると、[Headless UI の公開修正 56 件](docs/upstream-replay.md)を試せます。Chromium で 52 件の差を再現し、kiku が 19 件の修正を自動確認しました。修正を確認できた部品と操作の組み合わせは全 34 通りのうち 18 通りです。リストボックスのタップやダイアログのスクロールは、[ローカルで `--emulate-iphone` を付けて比較](docs/action-review.md#check-a-dialog-with-touch)できます。Chromium のエミュレーションを使っており、iPhone 実機と Safari は未検証です。

次のコマンドで修正前後の動作を手元で検査できます。未導入の場合は Chromium をインストールします。ダイアログのボタン名を変えた段階では問題が残り、Tab と Shift+Tab の移動を直すと解消します。指摘は `1 → 1 → 0`、成功時の終了コードは 0 です。

```sh
npx -y --package=@sakimyto/kiku@latest --package=playwright-core@1.65.2 --call "playwright-core install chromium && kiku demo"
```

### 見逃した不具合を手元で再現する

選択肢が表示される前に ↑ を押すと、最後の項目に移れるでしょうか。この版の `@sakimyto/kiku` と `playwright-core`、Chromium を導入した環境で、OFP のサンプルを試せます。

```sh
node --input-type=module -e 'import { createOfpCapsule } from "@sakimyto/kiku"; console.log(JSON.stringify(createOfpCapsule("deferred-listbox-options")))' > capsule.json
npx kiku feedback pack capsule.json --replay
```

`missed` は、再現できた不具合を kiku が見逃したという意味です。結果の `known` には、カプセルの元になった upstream の issue と、お使いの OS とブラウザエンジンで kiku が想定する結果が入ります。再現後の `registry` が `agrees` なら、kiku が把握済みの結果なので報告は不要です。`disagrees` なら報告する価値があります。カプセル自身の対照ページが期待どおりに動かない組み合わせでは、`known.verdict` が `no_control` になります。そこでの再現は終了コード 2 で終わり、報告すべき新しい情報があるかどうかをメッセージで伝えます。この版が見逃すと分かっている不具合の型は `npx kiku feedback gaps` で一覧できます。カプセルに URL、ログ、自由記述は含められません。外部送信はありません。

`ofp/1` カプセルでは、`kind: "package"` を指定して公開 npm パッケージ、固定バージョン、必要な場合は修正済みの固定バージョンを示せます。kiku はこのカプセルを手元で検査し、`known.verdict` を `untracked` とします。手元の replay が対応するのは組み込みプリセットだけです。パッケージはインストールせず、package カプセルへの `--replay` は検査後に終了コード 2 で終わります。

[検査結果を共有する](https://kiku.sakimyto.com/ja/#beta) · [選択式の公開報告](https://github.com/sakimyto/kiku/issues/new?template=beta.yml)

AI に報告案の作成を頼めます。投稿は任意です。確認した4項目と GitHub の投稿者名が公開されます。案件を特定できる情報は含めず、名前を出せない場合は投稿しないでください。

リポジトリで `bun run bench:components` を実行すると、部品ごとに試した操作と表示確認の範囲が分かります。[過去の不具合を使った導入評価と同意済み報告の集計手順](docs/component-evidence.md)も用意しています。

[不具合・エラーを報告](https://github.com/sakimyto/kiku/issues/new?template=bug.yml) · [改善・追加を提案](https://github.com/sakimyto/kiku/issues/new?template=idea.yml) · [脆弱性を非公開で報告](https://github.com/sakimyto/kiku/security/advisories/new)

誤検出や見逃しも Issue でお知らせください。実装は管理者が行い、外部からの PR は受け付けていません。

## サンプル

- [Tailwind を使わないショーケース](examples/showcase-app)
- [Vite + React](examples/vite-react)
- [Next.js](examples/nextjs-app)
- [Tailwind 移行時の計算スタイル比較](examples/tailwind-migration-parity)

## CLI と公開 API

### コアコマンド（UI State Oracle × Design Contract）

| コマンド | 用途 |
| --- | --- |
| `init` | `--harness [claude\|cursor\|codex\|all]` で検証フックを導入（`--url <loopback-url>`・`--no-url` 対応）。`--contract`・`--ci`・`--mcp`（`.mcp.json` 生成）・`--ai` でデザイン契約と設定も作成。 |
| `verify` | 画面・`--routes`・または `--crawl`（`--max-routes N`）で動的 UI 状態を実ブラウザ検査する（`--cmd "npm run dev"` 自動起動・`--screenshots-dir` 失敗証跡 PNG 保存・`--report-html` 証跡埋め込み・`--browser chromium\|firefox\|webkit`・`--allow-redirects`、HTTP 4xx/5xx は失敗） |
| `check` | 組み込みの静的バグ規則と任意のデザイン契約（`@theme`・CSS カスタムプロパティ・`DESIGN.md`・`kiku.contract.ts`）でソースを検査し、実行時検査への引き継ぎファイルを出す |
| `audit` | 静的検査と実行時検査をまとめる（`--cmd`・`--crawl`・`--routes`・`--screenshots-dir`・`--report-html`・`--browser`・`--format`・`--allow-redirects`・`--include-tests` 対応） |
| `mcp` | 6 つのコア MCP ツール（`kiku_verify`・`kiku_probe_widget`・`kiku_inspect_violation`・`kiku_check`・`kiku_audit`・`kiku_propose_fix`）と 2 つの互換維持ツール（`kiku_find_component`・`kiku_generate_palette`、CLI 対等オプション `crawl`・`maxRoutes`・`routes`・`budgetMs`・`browser`・`allowRedirects`・単体プローブ `delta` 分離）、契約リソース、オフライン検証済み 100 コンポーネントカタログ（`kiku://components`）を JSON-RPC 標準入出力で提供する |
| `hook` | Claude Code・Cursor・Codex CLI の `post-edit` / `stop` フック入力（stdin JSON）を受け、読み取り専用静的検査・任意 `--url` 実ブラウザ検査・ループ抑止を適用して JSON で応答する |
| `demo` | ローカルのダイアログで修正前後のフォーカス抜けを Chromium で検証する |
| `context` | 人やコーディングエージェント向けに契約の要点を出す |
| `doctor` | 実行環境と契約を診断する |
| `feedback` | ローカルの OFP カプセル検証・再現（`pack`）、既知の見逃し一覧（`gaps`）、ベータ報告案作成（`draft`）を行う（外部送信なし） |
| `probe-size` | クリック後の要素寸法の安定性や最小高さをプレビュー URL で検査する |
| `probe-menu` | Escape と Tab の後にメニュー再表示時のチェック保持を比較する |
| `version` | インストール済みのバージョンを表示する |

### 凍結・互換維持コマンド（互換維持のみ・新規拡張なし）

| コマンド | 用途 |
| --- | --- |
| `add` | 100 種類のゼロ依存検証済みコンポーネントを出力する（`--format html\|react\|vue`・`--out`・`--list`・`--dry-run`・`--force`） |
| `compile` | 契約から CSS を生成する（`--backend kiku-native --audit [--strict]` で未解決経路を含め監査、`--compare-css` で計算スタイル差分検証） |
| `typegen` | 契約から TypeScript の型宣言を生成する |

このほか 10 個の周辺コマンド（`palette`・`fmt`・`import`・`bundle`・`diff`・`analyze`・`schema`・`export`・`playground`・`lsp`）は後方互換のため残しており、新規拡張は行いません。`lift` は登録済みですが v0.1.0 では無効化しています（終了コード `2`）。

終了コードは、`0` が成功、`1` が指摘ありまたは複数ルート検査で到達失敗あり、`2` が引数・実行環境などのエラー、`3` がエラー未検出のまま検査未完了です。指摘ありかつ未完了なら `1` が優先されます。複数ルートの JSON では、最上位と `summary` の両方に `partial` が入ります。未完了の JSON には `budget-exhausted` や `disabled-trigger-timeout` などの理由が `partialReasons` に入ります。

`check` と `audit` は既定で `*.test.*`、`*.spec.*`、`__tests__/` を除外します。含めるには `--include-tests` を指定します。`check`、`audit`、`compile`、`context`、`typegen`、`doctor`、MCP、Vite のテーマ探索は、明示したパス（CLI は `--theme <path>`、Vite は `themeCssPath`）、`./theme.css`、対象ディレクトリ（既定では `./src`）配下で `tailwindcss` をインポートする唯一の CSS の順です。候補が複数ある場合は `--theme` で指定してください。

公開エクスポートは 4 つです。コアは `@sakimyto/kiku`（`.`、デザイン契約読み込み・静的検査・レポート）と `@sakimyto/kiku/oracle`（`./oracle`、実ブラウザ実行時検査）で、`@sakimyto/kiku/ui`（`./ui`、クラスヘルパー）と `@sakimyto/kiku/vite`（`./vite`、Vite 連携）は互換維持のため凍結しています。

ネイティブ CSS の `compile --backend kiku-native --audit --strict` は、クラスを特定できない箇所があれば理由を表示し、終了コード `1` を返します。診断行か直前の行に `// kiku-dynamic-ok` を書くと、その箇所を確認済みにできます。[診断の読み方](docs/getting-started.md#native-extraction-and-cli-diagnostics)

### エディタでの差分検査

プロジェクトごとにセッションを作り、更新のたびに対象ファイルの一覧を順序どおりに渡します。直前のソースとファイル別の検査結果をメモリに保持します。マップにないファイルは毎回ディスクから読みます。

```ts
import { createStaticCheckSession, parseContractBoundary } from "@sakimyto/kiku";

const check = createStaticCheckSession();
const contract = await parseContractBoundary({ designMdPath: "DESIGN.md" });
const sources = new Map([["src/App.tsx", "export const App = () => <button>OK</button>"]]);
const inspect = () => check({ contract, files: [...sources.keys()], inMemoryFiles: sources });

inspect();
sources.set("src/App.tsx", "export const App = () => <button>Save</button>");
console.log(inspect().diagnostics);
```

規約、テーマ、トークン、デザイン文書に変更があれば、規約を再解析して新しいオブジェクトを渡します。既存の規約オブジェクトは直接変更しないでください。規約の差し替え、作業ディレクトリや検査方針の変更時は全件を再解析します。毎回マニフェストを組み直し、保存済みの基準値と照合します。CIには従来の `kiku check` を使えます。

`bun run build` 後に `node scripts/benchmark-static-session.mjs fixtures/broken-app` を実行すると、起動を含むCLIの全件検査と、メモリ上で1ファイルずつ編集した後の再検査を比較できます。毎回、全件検査と結果が一致することも確認します。エディタとの同期とキャッシュの初期構築は再検査時間に含みません。

## kiku がしないこと

Tailwind v4 や shadcn との併用が既定です。Tailwind、フレームワーク、コンポーネントライブラリ、業務ロジックのテストを置き換えません。CSS 生成（`compile`）と部品コピー（`add`）は互換維持の任意機能です。アクセシビリティや全状態の網羅も保証しません。v0.1.0 は `check --fix` と `lift` によるソース書き換えを無効にしています。

[MIT ライセンス](LICENSE) · [変更履歴](CHANGELOG.md)

## リファレンスデザインシステムと公式サイト

[Kiku Reference](design-system/) は公式サイトが使う MIT・Tailwind 不使用のデザインシステムです。**全 100 検証済みコンポーネント**（**Zero-JS 標準 HTML/CSS 65 種** ＋ **オプトイン 0 依存 JS 拡張 35 種**）と **明暗 1,414 通りのコントラスト検査**を同梱しています。npm がなくても [スターター](design-system/starter/) をそのまま開け、AI 向けには全 100 種の検証済み HTML スニペットを `kiku mcp`（`kiku://components`）および [`https://kiku.sakimyto.com/data/components.json`](https://kiku.sakimyto.com/data/components.json) で公開しています。`kiku compile src --backend kiku-native --theme ... --audit` で抽出した候補クラスのルール出力可否を監査し、`--compare-css <baseline.css> --compare-url <url>`（`--browser chromium|firefox|webkit`・`--compare-report-html` 対応）で `::before`/`::after` を含む計算済みスタイル差分も検証できます。検査範囲は [自己検証レポート](https://kiku.sakimyto.com/ja/report/) を参照してください。

`bun run site:build` は英語・日本語の Studio を 320・768・1280px、明暗両テーマの Chromium で操作して検査します。Studio はプレビューの実測幅を表示し、同じサイズで隔離実測を行います。スマホ幅モードはプレビューを最大 375px に制限し、それより狭い画面では画面に収めます。ヘッダーでは言語と明暗の切替を同じ背景面で示し、言語リンクにキーボードでフォーカスして同じページの別言語版に移動できることも検査します。

同じタブ内の言語切替では、入力値と選択中のツールを一度だけブラウザ内で引き継ぎます。入力内容は URL に含めず、引き継げない場合は元の画面に残ります。320 × 667px では最初の画面にコード入力欄が見え、スクロール後に `Shift+Tab` で戻っても操作にフォーカスできます。URL 検査の主操作は対象へアクセスしない CLI コマンドのコピーです。任意の HTML 読み込みは分けて表示し、検査画面で元の入力に戻せます。

修正後はエディターの内容を変えずに、プレビューで修正前と比較できます。修正の前後でプレビューの幅・高さ・明暗表示が同じで、両方の実測が完了した場合だけ、指摘件数を並べます。「コードを検査」タブに戻ると、中断した実測をやり直します。実測に失敗した場合は「実測を再試行」で同じコードを再検査できます。Markdown レポートには実測中・実測不可の状態を明記し、スコアと SVG バッジは実測完了後に表示します。これらの操作は [実ブラウザ検査](site/studio-journey.ts) で確認しています。

## Verified バッジと OSS 法人スポンサー

`kiku verify` をエラー・警告 0 で通過したリポジトリ向けに、外部サービス依存ゼロの公式 SVG バッジを提供しています。

```md
[![Verified by Kiku](https://kiku.sakimyto.com/badge/verified.svg)](https://kiku.sakimyto.com)
```

`kiku` を 100% MIT オープンソースとして継続開発し、実ブラウザ動的オラクルおよび WCAG 2.2 / EU EAA / JIS 適合検証を深めるため、[GitHub Sponsors](https://github.com/sponsors/sakimyto) にて法人・個人スポンサーを受け付けています。

| プラン | 支援額 | 特典 |
| --- | --- | --- |
| **Gold** | $1,000 / 月 | `kiku.sakimyto.com` と `README` へのロゴ掲載、誤検出 24 時間優先対応 SLA、四半期ごとのデザイン契約・EAA/WCAG レビュー |
| **Silver** | $300 / 月 | `README` とリリースノートへのロゴ掲載、フレームワーク/コンポーネントアダプターの優先トリアージ |
| **Supporter** | $25 / 月 | GitHub Sponsors バッジ・リリース謝辞掲載 |

## 公式ドキュメントサイトのプライバシー

公開サイトはクエリやフラグメントのない正規URLでGoogle Analyticsを利用します。送信するのは正規ページの閲覧と、固定カテゴリに絞った許可済みイベント（`copy_install`・`try_lab`）だけで、URL・クリップボード本文・セレクター・エディタ入力は送信しません。CLI、MCPサーバー、配布用スターターにはタグを含みません。ローカルプレビューや、Global Privacy Control・Do Not Trackが有効な環境でも読み込みません。
