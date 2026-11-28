# kiku（規矩）

[English](README.md)

`DESIGN.md` と Tailwind CSS v4 の `@theme` を単一契約へ統合し、直交 7 `@layer` CSS のコンパイルとゼロテストの動的状態クロール検証を行う、AI 時代の基幹 UI CSS エンジンです。

## 主な特徴

- **Node.js / Bun 両対応とゼロブラウザ・コア分離。** `dist/` の ESM JS と `.d.ts` を出力し、Node.js（`>=20`）と Bun の両方で動作します（`exports`: `.`, `./ui`, `./primitives`, `./vite`, `./oracle`）。静的検査・型生成・コンパイル・`kiku lift`・`kiku/primitives` はブラウザ依存なしで完結し、`playwright-core` は `kiku/oracle` / `verify` 時のみ遅延ロードされる optional peer です。
- **直交 7 `@layer` カスケード（`@layer kiku.*`）。** ロール層（`kiku.role.base`, `kiku.role.variant`）と配置層（`kiku.layout`）が互いに素な CSS プロパティを所有します。Contract Lock が上書きをコンパイル時に拒否するため、`tailwind-merge` や `cva` が不要になります。
- **厳格型チェック付き `createKiku()`・`kiku typegen`・CSS 圧縮。** `defineContract` + `createKiku()` および `kiku typegen` により、未定義ロール・不正バリアント値を TypeScript コンパイル時に検出します。`kiku-native` は `--minify` に対応し、Grid・`@container` / `@md:`・`dark:`・`space-y-*` / `space-x-*`・`group-hover:`・`focus-within:`・`line-clamp-*`・`aspect-*`・複合擬似クラスを出力します。
- **多フレームワーク横断検査と CI ネイティブ出力（SARIF 2.1.0 / `--fix`）。** `.tsx` / `.jsx` に加え、`.html` / `.htm` / `.astro` / `.svelte` / `.vue` テンプレートのコントラスト・重なり順・親 `overflow` を同一エンジンで検査し、`--format json|pretty|sarif` と安全な自動修復（`kiku check --fix`）を提供します。
- **既存コード移行支援（`kiku lift`）。** 既存の `cva()` 定義を `kiku.contract.ts` 向けレシピへ抽出し、冗長なボタン/入力クラス列を `kiku()` 呼び出しへ自動昇格します（移行 fixture でクラス数 `72.7%` 削減）。
- **契約統合 UI プリミティブ（`kiku/primitives`）。** `buttonAttrs`、`fieldAttrs`、`dialogAttrs`、`popoverAttrs`、`tabsAttrs`、`menuAttrs` の 6 種とゼロ依存ランタイム `KIKU_PRIMITIVES_RUNTIME_SCRIPT` を同梱し、Radix や Tailwind なしで Escape 復帰・フォーカストラップ・矢印キー移動を満たします。
- **ゼロテスト動的状態オラクル（`kiku verify`）。** Base UI、Radix UI、Ark/Zag、ネイティブ `<dialog>`・`[popover]`・`[commandfor]` を自動検出し、375px / 1280px で開閉・Tab・Arrow・Escape 遷移を巡回して見切れ・重なり・遮蔽・フォーカス漏れ・コントラスト違反を検出します。
- **AI 修復収束と反ハック。** OKLCH 契約トークン逆引き候補、前回比 `delta` 差分（`fixed`, `remaining`, `newlyIntroduced`）、MCP Resource `kiku://contract/compact`、および属性削除や ignore 増加を止める `ANTI_HACK_REGRESSION` を内蔵しています。
- **AI スロップ 5 規約。** オプトイン `aesthetics` 契約でカード入れ子上限（2 段）、主 CTA 過多、平板見出し、過長本文（75ch 超）、キーボード操作不能を検出します。

## クイックスタート

```bash
bun install
bun run build
bun run typecheck
bun test
bun run bench
bun run bench:repair
```

## 実測結果（2026-11-28）

`bun run build && bun run typecheck && bun test && bun run bench && bun run bench:repair` によるローカル実測値（10 ファイル・`31 pass / 0 fail / 186 expect()`、`tsc --noEmit` エラー 0 件、`dist/` 57 ファイル / JS 19 + `.d.ts` 19 生成）：

| 指標 | 実測値 | 目標 | 判定 |
|---|---|---|---|
| ランタイムバグ検出率（`broken-app`） | `13 / 13` 種別（`100%`） | `9 / 10` 以上 | PASS |
| 静的検査検出種別（TSX + HTML/Vue/Svelte/Astro） | `9` 種別（+ テンプレート横断） | 網羅 | PASS |
| 偽陽性率（`clean-app`） | `0.00%`（error `0` / warn `0`） | `5%` 未満 | PASS |
| 静的検査レイテンシ（中央値） | `1.83ms` | `200ms` 以下 | PASS |
| 全画面 `kiku verify`（2 viewport 並列・中央値） | `551.47ms` | `2,000ms` 未満 | PASS |
| 単体 `kiku_probe_widget`（中央値） | `253.46ms` | `500ms` 未満 | PASS |
| 50 行テーブル画面（`table50`） | `659.22ms`（代表 `2` 件抽出、50 行目見切れ検出） | `2,000ms` 未満 | PASS |
| `kiku-native` 出力 CSS サイズ | `5,744 bytes`（role `13` / layout `13` ルール） | 軽量 | PASS |
| ゼロ Tailwind ショーケース（`kiku/primitives` + `kiku-native`） | `7,430 bytes` CSS、widget `5` 件、error `0` / warn `0`（`896.41ms`） | 合格 | PASS |
| `kiku lift` クラス数削減率 | `72.7%`（`11` クラスから `3` クラス） | 削減 | PASS |
| 圧縮契約（`kiku://contract/compact`） | `598 chars`（推定 `150` tokens） | `300` tokens 以下 | PASS |
| 診断レポート（13 種別フル検出時） | 推定 `1,922` tokens（`7,912` bytes） | `2,000` tokens 以下 | PASS |
| 閉ループ修復収束（`bench:repair`） | 静的 `18 -> 14`（`3` 件自動修復・反ハック `0`）／動的 `9 -> 0`（`1` 回修正で収束、累計 `1,378` tokens・新規悪化 `0`） | 収束 | PASS |
| 副作用安全（`probe-only`） | 初期 GraphQL `POST` 通過、プローブ中 `POST` 遮断 | 両立 | PASS |
| 反ハック耐性 | 静的 `4` 件・動的 `3` 件の回避を阻止 | 抜け道 `0` | PASS |

未計測範囲：実際の npm 公開（レジストリ配布）および実運用アプリ上での複数 AI LLM 試行による修復ターン比較実験。

## 設計正本

- [docs/concept-and-design.md](docs/concept-and-design.md)
