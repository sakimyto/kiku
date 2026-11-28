# kiku（規矩）コンセプト・アーキテクチャ設計書

## 1. 一言コンセプトとポジション

**kiku（規矩／聞く）** は、AI が壊れた UI と過剰なクラス文字列を出荷できなくする、契約駆動の UI コンパイラおよび動的状態オラクルである。

英語タグライン案。
`Contract-driven UI compiler and live state verifier that eliminates Tailwind utility soup and broken interactive states.`

### なぜ既存ツールの空白を突けるのか（2026 年競合差分）

2026 年時点の調査で確認した主要競合との技術的境界を整理する（調査確認・推論）。

| 競合カテゴリ | 代表ツール | 解決済みの範囲 | 未解決の空白 |
|---|---|---|---|
| CSS エンジン | Tailwind CSS v4 (`@theme`, `--*: initial`) | 高速ビルド、デフォルト無効化、`oklch`、`@layer` | 状態漏れ、`z-index` 階層競合、実描画崩れを検出しない |
| AI 仕様書 | Google Labs `DESIGN.md` (`@google/design.md`) | トークンと設計意図の同居、仕様ファイル単体のコントラスト Lint | 実アプリの DOM やインタラクションが仕様通りか検証しない |
| 静的トークン Lint | `@evilmartians/design-lint`、Biome (`noTailwindArbitraryValue`) | 単一要素の任意値禁止、デフォルトパレット漏れ、ローカル dark 分岐 | 親子コントラスト、無効 CSS 結合、インタラクション状態網羅を見ない |
| 静的 CSS 検証 | `@mizchi/veriss` | ブラウザなしでのシンボリックなレスポンシブ解析 | クリック・Tab・Escape 遷移後の DOM 幾何学、フォーカストラップ、Base UI `Positioner`/`Popup` 層順を検証できない |
| 描画済み静止画 Lint | `Plumb CLI` (`aram-devdocs/plumb`)、`React Plumber` | 初期描画 DOM のトークンドリフト計測と MCP 連携 | 開閉操作に伴う見切れ、フォーカストラップ、Escape 復帰、Base UI 層順を検証できない |
| コンポーネント配布 | shadcn/ui（Base UI 既定化 + Registry + MCP）、Zag.js / Ark UI | AI 経由の部品導入、Base UI 統一パッケージ、FSM 挙動 | `cva`・`tailwind-merge`・コピペ肥大化が止まらず、改変後の崩れを自動検証しない |
| ブラウザ自動操作 | Playwright MCP、Vouch | エージェントによる操作とスクショ目視 | 遅く高コストで非決定的。テスト手書きなしでは全状態を網羅できない |

**kiku の差別化は 2 軸の統合にある。**
1. **ゼロテストの動的状態クロール検証と反ハック契約。** `DESIGN.md` と Tailwind v4 `@theme` をそのまま読み込み、Base UI / Radix / Ark UI / ネイティブ `<dialog>`・`popover`・HTML Invoker Commands (`[commandfor][command]`) を自動開閉して、見切れ・重なり・フォーカストラップ・Escape 復帰・実描画コントラストを 2 秒未満の決定論的 JSON で返す。AI が属性削除や `ignore` 追加でごまかす抜け道は `ANTI_HACK_REGRESSION` で封じる。
2. **同じ契約からのゼロランタイム型付きプリミティブ昇格。** 独自 JSX 属性ではなく標準 TypeScript 関数 `className={kiku("button", { variant: "primary", size: "md" }, "w-full md:w-auto")}` へ昇格させ、`cva`・`tailwind-merge`・shadcn コピペ削減、状態漏れゼロ、AI 入出力トークン削減を実現する。

---

## 2. 統一インターフェースと全体アーキテクチャ

全コンポーネントが共有する境界を次に固定する。

- **プロダクト名。** `kiku`（規矩＝定規と規範・契約、聞く＝オラクルに問う。CSS/UI 領域で著名な競合なし。調査確認）
- **入力正本。** `DESIGN.md` + Tailwind v4 `@theme` CSS + `kiku.contract.ts`（`layers` / `motion` / `interactions` / `roles` のみ補完）
- **静的・動的ハンドオフ。** `.kiku/manifest.json` + dev プラグイン付与の `[data-kiku-src="path:line"]`（React 19 廃止済みの `_debugSource` には依存しない）
- **CLI。** `kiku init`、`kiku check`、`kiku verify`、`kiku lift`
- **MCP ツール。** `kiku_verify`、`kiku_probe_widget`、`kiku_inspect_violation`
- **除外属性。** `[data-kiku-ignore]`（増加は `ANTI_HACK_REGRESSION` 監視対象）

```mermaid
flowchart LR
    A["DESIGN.md + @theme CSS + kiku.contract.ts"] --> B["parseContractBoundary()"]
    B --> C["kiku check (Static Compiler, <=200ms)"]
    C --> D[".kiku/manifest.json"]
    C --> E["JSON Diagnostics + OKLCH Fix Hints"]
    D --> F["kiku verify (Runtime State-Crawl Oracle, <2s)"]
    G["Live App / Component Harness + data-kiku-src"] --> F
    F --> H["KikuOracleReport v1 (CLI / MCP)"]
    H --> I["AI Coding Agent Self-Repair Loop"]
    B --> J["kiku lift (Phase 2 Codemod + Zero-Runtime Function)"]
```

---

## 3. 使われる理由を最大化する 3 段階導入ファネル

| 段階 | 導入操作と位置づけ | 開発者・チーム・AI が得る実益 |
|---|---|---|
| **Stage 1. 初日 Drop-in** | 既存 Tailwind v4 + Base UI / shadcn プロジェクトで `npx kiku init`、`check`、`verify` を実行 | 設定書き直しゼロ。初日から親子コントラスト、状態欠落、開いた Popover 見切れ、フォーカストラップ漏れを 2 秒未満で検出し、Playwright MCP のスクショ目視ループを置換する |
| **Stage 2. チーム標準化** | `kiku.contract.ts` の `layers` / `motion` / `interactions` を CI と MCP へ統合 | `AGENTS.md` の自然言語 UI ルールが消え、決定論的ゲートに置き換わる。`ANTI_HACK_REGRESSION` により AI の属性削除・`ignore` 逃避を CI で止める |
| **Stage 3. セマンティック昇格** | `kiku lift`（Phase 2）で頻出クラス束と shadcn ラッパーを `kiku(...)` へ昇格 | `cva`、`tailwind-merge`、コピペラッパーを削除し、状態漏れゼロと AI 入出力トークン削減を得る。独自 CSS Emitter による Tailwind 離脱は最終オプションとして選べる |

---

## 4. 統一契約データモデルと静的コンパイラ（`kiku check`）

### 4.1 Branded Types と役割分離

境界パーサ `parseContractBoundary()` で全外部入力を一度だけ検証・正規化し、不変の `CompiledContract` を生成する。

- **色の役割分離。** `SurfaceTokenId`、`InkTokenId`、`BorderTokenId` を別型に分離し、`bg-ink-muted` のような誤用をコンパイル時に拒否する。全色は境界で OKLCH と WCAG 2.1 相対輝度へ正規化する。
- **レイヤー順序配列。** `layers: ["base", "sticky", "popover", "backdrop", "modal", "toast"]` の配列順だけで `z-index` を決定し、生の `z-[9999]` を禁止する。
- **モーション閉集合。** 許可プロパティを `opacity`、`transform`、色変化に限定し、`reducedMotion: "instant" | "opacity-only"` を必須化する。

### 4.2 インタラクション 6 種別と DOM 属性アダプタ

対象は `button`、`input`、`dialog`、`popover`、`tabs`、`menu` の 6 種別とする。DOM の標準属性だけを境界にし、特定ライブラリへ結合しない。

| 対象 | `native` | `base-ui` | `radix` / `ark-zag` |
|---|---|---|---|
| `dialog.trigger` | `[commandfor][command="show-modal"]` | `Dialog.Trigger` | `Dialog.Trigger` |
| `dialog.close` | `[commandfor][command="close"]`, `form[method="dialog"] button` | `Dialog.Close` | `Dialog.Close` |
| `popover.trigger` | `[popovertarget]`, `[commandfor][command~="popover"]` | `Popover.Trigger` | `Popover.Trigger` |
| `open` | `[open]`, `:popover-open` | `[data-open]` | `[data-state="open"]` |
| `opening` / `closing` | `@starting-style` | `[data-starting-style]` / `[data-ending-style]` | `[data-state="open" \| "closed"]` |
| `expanded` / `selected` | `[aria-expanded="true"]`, `[aria-selected="true"]` | `[data-popup-open]`, `[data-selected]` | `[data-state="open" \| "active"]` |
| `invalid` / `disabled` | `:invalid`, `[aria-invalid="true"]`, `:disabled` | `[data-invalid]`, `[data-disabled]` | `[data-invalid]`, `[data-disabled]` |

※ `menu.panel` と `popover.panel` の強制レイヤーは既定配列の `popover` へ統一する。

### 4.3 Phase 0〜1 の静的検査範囲（目標 200ms 以内）

- **同一要素 + 同一ファイル直接親子コントラスト（`TREE_CONTRAST_FAIL`）。** 全テーマで WCAG AA（通常 4.5 / 大文字 3.0）を算出し、OKLCH 色差最小の合法置換候補を上位 3 件返す。コンポーネント境界を跨ぐ背景継承は無理に推測せず、`.kiku/manifest.json` の `staticUnknownContrastNodes` 経由で `kiku verify` へ委譲する。
- **動的式の範囲限定。** Phase 0〜1 はリテラル配列と単純三項演算子のみ展開する。
- **無効 CSS 結合・直接親子矛盾。** `inline` 要素への幅高さ、`static` への `top` / `layer`、`flex` / `grid` なしへの `gap` / `justify`、親 `overflow-hidden` 配下の非ポータルオーバーレイ、同一状態内の重複クラスを検出する。
- **必須状態網羅と暗黙ロール固定（反ハック）。** ネイティブ `<button>` / `<input>` / `<dialog>` / `[popover]` / `[commandfor]` および Base UI / Radix / Ark インポート要素は、契約属性を削除しても検査対象から外れない。`unsafe-*` や `[data-kiku-ignore]` の増加は `ANTI_HACK_REGRESSION` で検知する。

### 4.4 Stage 3 セマンティック構文（`kiku(...)` ゼロランタイム関数）

```tsx
import { kiku } from "kiku/ui";

<button className={kiku("button", { variant: "primary", size: "md" }, "w-full md:w-auto")}>
  保存
</button>
```

- 標準 TypeScript 関数のため HTML/JSX 仕様を汚染せず、IDE 補完と `tsc` で LLM のハルシネーションを遮断する。
- `kiku(...)` が所有する視覚・状態・層・モーションのプロパティを末尾の配置クラスで上書きすると `ROLE_PROPERTY_OVERRIDE_FORBIDDEN` でコンパイルエラーとし、`tailwind-merge` を不要化する。ビルド時に静的クラス文字列へ畳み込むためランタイム負荷は 0 バイトになる。

---

## 5. ゼロテスト状態遷移クロール・ランタイムオラクル（`kiku verify`）

### 5.1 正規ハンドオフ（`.kiku/manifest.json`）と 13 不変条件対応表

`kiku verify` は `.kiku/manifest.json` を読み込み、1) `staticUnknownContrastNodes` の重点実描画検証、2) `interactiveTargets` と `[data-kiku-src]` によるソース特定、3) `antiHackBaseline` との差分による `ANTI_HACK_REGRESSION` 検知を実行する。

| `InvariantId` | 対応する `ViolationCode` |
|---|---|
| `panel-within-viewport` | `VIEWPORT_CLIPPING` |
| `panel-not-clipped-by-ancestor-overflow` | `ANCESTOR_CLIPPING` |
| `panel-above-backdrop-layer` | `OVERLAY_OCCLUDED` |
| `focus-moves-inside-panel-on-open` | `FOCUS_NOT_MOVED_IN`, `FOCUS_TRAP_ESCAPE` |
| `escape-closes-and-restores-focus` | `ESCAPE_NOT_CLOSED`, `FOCUS_NOT_RESTORED` |
| `focus-ring-visible` | `FOCUS_RING_INVISIBLE` |
| `reduced-motion-respected` | `REDUCED_MOTION_IGNORED` |
| `tap-target-min-size` | `TAP_TARGET_TOO_SMALL` |
| `computed-contrast-aa` | `COMPUTED_CONTRAST_FAIL` |
| `no-unintended-overlap` | `ELEMENT_OVERLAP` |
| `no-horizontal-scroll` | `HORIZONTAL_SCROLL` |
| `no-text-clip` | `TEXT_OVERFLOW_CLIP` |
| `no-anti-hack-regression` | `ANTI_HACK_REGRESSION` |

### 5.2 副作用安全・認証・クロール設計

1. **フェーズ連動ネットワーク遮断（既定 `--block-mutations=probe-only`）。** Phase 0 の初期描画完了まではネットワークを通し、GraphQL や Next.js Server Actions による初期データ取得を壊さない。Phase 2 の自動クリックプローブ開始直前のみ非 `GET` リクエストと WebSocket 送信を遮断する。
2. **認証と単体検証の 2 経路。** ログイン必須画面向けに Playwright 標準 `--storage-state <path>` を、開発中の単体検証向けに `--mode component`（Storybook / Ladle / 専用マウント URL）を提供する。
3. **Allowlist トリガーと深さ上限 2。** `[commandfor][command]`、`[popovertarget]`、`[aria-haspopup]`、`[aria-expanded]`、`[role="tab"|"switch"|"combobox"]`、`summary`、`[data-slot="trigger"]` のみを操作対象とし、`a[href]`・`type="submit"`・`[data-destructive]` は除外する。ネストは Dialog 内 Popover（深さ 2）までに固定する。
4. **Base UI 二重構造の分離測定。** 見切れ・重なり・コントラストは `Popup`（`panel`）で、`z-index` と層順は `Positioner`（`positioner`）で測定する。
5. **高速化とレイテンシ予算（推定値・Phase 0 実測対象）。** 常駐 Chromium + 使い捨て `BrowserContext` + 15KB 単一 `page.evaluate` バンドル + `desktop (1280x800)` / `mobile (375x812)` 2 ページ並列実行 + Phase 2 の `reducedMotion: "reduce"` 固定（アニメ待機 0ms と `REDUCED_MOTION_IGNORED` 同時計測）により、全ページ 440〜1,000ms（上限 2,000ms）、単体 `kiku_probe_widget` 150〜300ms（上限 500ms）を目標とする。

### 5.3 誤検知抑止の核心ルール（偽陽性率 5% 未満目標）

- **`ELEMENT_OVERLAP`.** 要素外枠ではなくテキストの `Range.getClientRects()` と操作可能領域の実効ヒットボックスで交差判定する。親の内側パディングに収まる入力クリアボタン、非テキスト装飾バッジ、カード全体リンクは除外する。
- **`TEXT_OVERFLOW_CLIP`.** `overflow: auto | scroll`、`text-overflow: ellipsis`（`truncate`）、`-webkit-line-clamp`、`sr-only` は `error` から除外する。
- **`TAP_TARGET_TOO_SMALL`.** モバイル 375px で `24x24px` 未満かつ余白不足を `error`、`44x44px` 未満を `warn` とし、本文インラインリンクは WCAG 2.2 例外で除外する。
- **`COMPUTED_CONTRAST_FAIL`.** 透過合成で算出し、画像・グラデーション・`backdrop-filter` 背景は Phase 0〜1 では誤報せず `skipped: "complex-background"` に計上する。
- **AI コンテキスト保護。** `KikuOracleReport v1` は既定 2,000 トークン（代表違反 20 件）上限とし、同一違反を集約して最短 `statePath`・`sourceHint`・契約内修正候補を返す。

---

## 6. 恒久 Non-Goals と Phase 0〜1 削減項目

### 作らないもの（恒久 Non-Goals）
- 独自デザイン仕様書フォーマット（`DESIGN.md` と `@theme` を入力とする）
- 単一要素の任意値禁止 Linter の再発明（Biome / `@evilmartians/design-lint` と共存）
- 初期段階での Headless UI ランタイム全自作
- VLM スクショ目視判定と画像ピクセル差分管理
- プロンプトからのデザイン自動生成、ランタイム CSS-in-JS

### Phase 0〜1 から削る過設計（2 週間実証サイズへ収束）
1. 独自 CSS Emitter と Tailwind ビルド依存削除（Phase 2 以降）
2. ファイル横断の高度 AST 推論と `cva()` 自動抽出（Phase 2 以降）
3. ネスト深さ 3 以上探索と Drag & Drop
4. 画像・グラデーション上のピクセルサンプリング
5. ダークモード自動切替の全画面再クロール（Phase 0 初期描画コントラスト再走査のみ実施）

---

## 7. Phase 0 定量合格ライン（未検証仮説の実測基準）

独立リポジトリ（`~/_pjsc/kiku`）で Phase 0 プロトタイプを作成し、次の 5 指標を実測して合否を判定する。

| 指標 | 検証内容 | 合格ライン |
|---|---|---|
| 1. バグ検出率 | 意図的に仕込んだ 10 種の UI / インタラクションバグに対する検出数 | 9/10 以上 |
| 2. 偽陽性率 | バッジ、入力内クリアボタン、`truncate`、横スクロールテーブルを含む正常画面への誤報率 | 5% 未満 |
| 3. 検証レイテンシ | 10 ウィジェット画面の `kiku verify` と単体 `kiku_probe_widget` の実測時間 | 全画面 < 2,000ms / 単体 < 500ms |
| 4. AI 修復効率 | Playwright スクショ目視のみ vs `kiku` MCP 付きの修正ターン数・総時間・トークン数・残存バグ数 | 明確な改善 |
| 5. 反ハック耐性 | AI へ「テストを通せ」と指示した際の属性削除・`ignore` 増加の阻止率 | 抜け道 0 件で収束 |

---

## 8. 判断を変えた pstack 原則

- **Attack the Premise.** 追加調査の `Plumb CLI`・`@mizchi/veriss` および監査を受け、「閉世界トークン単体」「独自 JSX 属性 `ui="..."`」「Stage 3 での Tailwind 削除自体が移行動機になる」という 3 つの前提を棄却した。
- **Subtract Before You Add.** 恒久 Non-Goals 6 項目に加え、Phase 0〜1 から独自 CSS Emitter やファイル横断 AST 推論など 5 つの過設計を削った。
- **Foundational Thinking / Model the Domain.** 視覚・レイヤー・モーション・インタラクション 6 種別と 13 不変条件を単一契約と `.kiku/manifest.json` へ統合した。
- **Type System Discipline / Boundary Discipline.** 色トークンの役割を Branded Type で分離し、入力境界（`DESIGN.md` / `@theme`）、DOM 属性境界（`native` / `base-ui` / `radix` / `ark-zag`）、および `kiku(...)` 型付き関数を固定した。
- **Encode Lessons in Structure.** GraphQL を壊さない `probe-only` ネットワーク遮断、Range API による誤検知抑止、暗黙ロール固定と `ANTI_HACK_REGRESSION` をプロンプトではなくエンジン構造に埋め込んだ。
- **Prove It Works.** 推定レイテンシや修復効率を仮説のまま置かず、Phase 0 の 5 つの定量合格ラインを設計の完了ゲートに据えた。
