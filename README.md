# kiku（規矩）

AI が壊れた UI と過剰なクラス文字列を出荷できなくする、契約駆動の UI コンパイラおよび動的状態オラクル。

`DESIGN.md` と Tailwind v4 `@theme` CSS をそのまま入力として受け取り、静的文脈検査（`kiku check`）とゼロテストの状態遷移クロール検証（`kiku verify` / MCP）を単一契約（`kiku.contract.ts` + `.kiku/manifest.json`）で実行する。

## クイックスタート

```bash
bun install
bun run typecheck
bun test
bun run bench
```

CLI コマンド一覧。

```bash
bun run src/cli.ts init
bun run src/cli.ts check fixtures/broken-app/SettingsPage.tsx --design fixtures/DESIGN.md --theme fixtures/theme.css --contract fixtures/kiku.contract.ts
bun run src/cli.ts verify http://localhost:3000/settings --viewports 1280x800,375x812
bun run src/cli.ts mcp
```

## Phase 0 実測結果（2026-11-28）

`bun run bench` によるローカル Chromium 実測値。

| 指標 | 実測値 | 目標 | 判定 |
|---|---|---|---|
| ランタイムバグ検出率（`broken-app`） | 13/13 種別（100%） | 9/10 以上 | PASS |
| 静的検査検出種別（`SettingsPage.tsx`） | 9 種別（コントラスト・役割誤用・無効 CSS・状態欠落・生 `z-index`・クリップ予兆・Contract Lock） | 構造検査網羅 | PASS |
| 偽陽性率（`clean-app` 現実 UI 画面） | 0.00%（error 0 / warn 0） | 5% 未満 | PASS |
| 静的検査レイテンシ（中央値） | 0.50ms | 200ms 以下 | PASS |
| 全画面 `kiku verify`（2 viewport 並列・中央値） | 174.39ms | 2,000ms 未満 | PASS |
| 単体 `kiku_probe_widget`（中央値） | 91.57ms | 500ms 未満 | PASS |
| 診断レポート推定トークン数 | 1,887 tokens（7,788 bytes） | 2,000 tokens 以下 | PASS |
| 副作用安全（`probe-only`） | 初期 GraphQL `POST` 通過、操作中 `POST /api/mutate` 遮断 | 両立 | PASS |
| 反ハック耐性（`ANTI_HACK_REGRESSION`） | 静的 4 件・動的 3 件検知 | 抜け道 0 | PASS |

未計測範囲として、複数 AI エージェントによる「Playwright スクショ目視のみ vs `kiku` MCP 付き」の修正ターン比較実験は Phase 0.5 の対象とする。

## ドキュメント

- 設計正本: [docs/concept-and-design.md](docs/concept-and-design.md)
