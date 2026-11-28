# kiku（規矩）

[English](README.md)

`DESIGN.md` と Tailwind CSS v4 の `@theme` を単一契約へ統合し、直交 7 `@layer` CSS のコンパイルとゼロテストの動的状態クロール検証を行う、AI 時代の基幹 UI CSS エンジンです。

## 主な特徴

- **直交 7 `@layer` カスケード（`@layer kiku.*`）。** ロール層（`kiku.role.base`, `kiku.role.variant`）と配置層（`kiku.layout`）が互いに素な CSS プロパティを所有します。Contract Lock が上書きをコンパイル時に拒否するため、`tailwind-merge` や `cva` が不要になります。
- **2 モードコンパイルと 2 バックエンド。** 静的リテラルの `kiku("button", { variant: "primary", size: "md" }, "w-full")` はビルド時に定数文字列（0 byte）へ畳み込みます。動的バリアントは閉集合ルックアップ `__kikuLookup` へ変換し、同じ IR から `tailwind-v4` 互換と `kiku-native`（Tailwind ゼロのスタンドアロン CSS）の両方を出力します。
- **ゼロテスト動的状態オラクル（`kiku verify`）。** Base UI、Radix UI、Ark/Zag、ネイティブ `<dialog>`・`[popover]`・`[commandfor]` を自動検出し、375px / 1280px で開閉・Tab・Arrow・Escape 遷移を巡回して見切れ・重なり・遮蔽・フォーカス漏れ・コントラスト違反を検出します。
- **AI 修復収束と反ハック。** OKLCH 契約トークン逆引き候補、前回比 `delta` 差分（`fixed`, `remaining`, `newlyIntroduced`）、MCP Resource `kiku://contract/compact`、および属性削除や ignore 増加を止める `ANTI_HACK_REGRESSION` を内蔵しています。
- **AI スロップ 5 規約。** オプトイン `aesthetics` 契約でカード入れ子上限（2 段）、主 CTA 過多、平板見出し、過長本文（75ch 超）、キーボード操作不能を検出します。

## クイックスタート

```bash
bun install
bun run typecheck
bun test
bun run bench
```

## Phase 1 実測結果（2026-11-28）

`bun run typecheck && bun test && bun run bench` によるローカル実測値（`21 pass / 0 fail / 101 expect()`、`tsc --noEmit` エラー 0 件）：

| 指標 | 実測値 | 目標 | 判定 |
|---|---|---|---|
| ランタイムバグ検出率（`broken-app`） | `13 / 13` 種別（`100%`） | `9 / 10` 以上 | PASS |
| 静的検査検出種別（`SettingsPage.tsx`） | `9` 種別（+ `DEEP_CARD_NESTING`, `ANTI_HACK_REGRESSION`） | 網羅 | PASS |
| 偽陽性率（`clean-app`） | `0.00%`（error `0` / warn `0`） | `5%` 未満 | PASS |
| 静的検査レイテンシ（中央値） | `3.50ms` | `200ms` 以下 | PASS |
| 全画面 `kiku verify`（2 viewport 並列・中央値） | `538.36ms` | `2,000ms` 未満 | PASS |
| 単体 `kiku_probe_widget`（中央値） | `272.91ms` | `500ms` 未満 | PASS |
| 50 行テーブル画面（`table50`） | `493.21ms`（代表 `2` 件抽出、50 行目見切れ検出） | `2,000ms` 未満 | PASS |
| `kiku-native` 出力 CSS サイズ | `3,610 bytes`（role `4` / layout `13` ルール） | 軽量 | PASS |
| 圧縮契約（`kiku://contract/compact`） | `598 chars`（推定 `150` tokens） | `300` tokens 以下 | PASS |
| 診断レポート（13 種別フル検出時） | 推定 `1,991` tokens（`8,204` bytes） | `2,000` tokens 以下 | PASS |
| 副作用安全（`probe-only`） | 初期 GraphQL `POST` 通過、プローブ中 `POST` 遮断 | 両立 | PASS |
| 反ハック耐性 | 静的 `4` 件・動的 `3` 件の回避を阻止 | 抜け道 `0` | PASS |

未計測範囲：実際の AI エージェント複数試行による「Playwright スクショ目視のみ vs `kiku` MCP 付き」の修正ターン比較実験。

## 設計正本

- [docs/concept-and-design.md](docs/concept-and-design.md)
