# kikuコンセプト・アーキテクチャ設計書 v2

## 1. 一言コンセプトと世界標準へのポジション

**kiku** は、UI 契約から直交 `@layer` CSS をコンパイルし、ゼロテストの動的状態クロールで描画とインタラクションを保証する、AI 時代の基幹 UI CSS エンジンである。

英語タグライン。
`Contract-driven CSS compiler and live state oracle that eliminates Tailwind utility soup, runtime merge hacks, and broken UI states.`

### 2026 年競合との技術的境界

| 競合カテゴリ | 代表ツール | 解決済みの範囲 | 残っている構造空白 |
|---|---|---|---|
| CSS エンジン | Tailwind CSS v4 (`@theme`, `--*: initial`) | 高速ビルド、デフォルト無効化、`oklch`、`@layer` | 状態漏れ、`z-index` 競合、`tailwind-merge` 依存、実描画崩れを検知しない |
| AI 仕様書 | Google Labs `DESIGN.md` (`@google/design.md`) | トークンと設計意図の同居、仕様単体のコントラスト Lint | 実アプリの DOM とインタラクションを検証しない |
| 静的トークン Lint | `@evilmartians/design-lint`、Biome (`noTailwindArbitraryValue`) | 単一要素の任意値禁止、デフォルトパレット漏れ | 親子実コントラスト、無効 CSS 結合、状態網羅、AI スロップを見ない |
| 静的 CSS 検証 | `@mizchi/veriss` | ブラウザなしでのシンボリックなレスポンシブ解析 | クリック・Tab・Escape 遷移後の DOM 幾何学と Base UI 層順を検証できない |
| 描画済み静止画 Lint | `Plumb CLI`、`React Plumber` | 初期描画 DOM のトークンドリフト計測 | 操作に伴う見切れ・フォーカストラップ・復帰・キーボード遷移を検証できない |
| コンポーネント配布 | shadcn/ui（Base UI 既定化 + Registry + MCP）、Zag.js / Ark UI | AI 経由の部品導入、FSM 挙動 | `cva`・`tailwind-merge`・コピペ肥大化が止まらず、改変後の崩れを検証しない |
| ブラウザ自動操作 | Playwright MCP、Vouch | エージェントによる操作とスクショ目視 | 遅く高コストで非決定的。テスト手書きなしでは全状態を網羅できない |

**kiku が世界で選ばれる 3 つの根拠。**
1. **Universal Core CSS.** フレームワーク非依存の直交 7 `@layer` CSS モデルを一次仕様とし、HTML/Astro/Svelte/Vue/React すべてで動作する。TS/JSX 向けにはゼロランタイム型付き関数 `kiku(...)` を提供する。
2. **原則的に `tailwind-merge` と `cva` を消滅させる。** ロール層が所有する視覚属性と配置層が所有するレイアウト属性を互いに素に分離し、ビルド時に静的クラス文字列へ畳み込む。
3. **1 契約からビルド検証と実ブラウザ状態クロールが完結する。** `DESIGN.md` と `@theme` をそのまま取り込み、静的文脈検査・動的状態遷移オラクル・AI スロップ防止・前回比 `delta` 修復ループを 1 つの契約で駆動する。

### 1.5 やらないこと（Non-Goals）と垂直 1 点集中の憲法

kiku は機能を横へ広げない。世界で唯一無二に突き抜ける垂直軸は **「ゼロテストの実ブラウザ動的状態オラクル × 0% 誤検出 × AI 1 ターン収束」** の 1 点だけに絞る。

- **やらないこと（意図的に捨てる領域）:**
  1. **コンポーネントライブラリ競争をやらない。** 多フレームワーク向け配布フォーマット増殖・部品数競争・ブラウザ Kit ダウンロード等の横展開はしない。Kiku Reference は「ゼロ依存で検証通過する最小見本」にとどめる。
  2. **汎用デザイン／配色ツール競争をやらない。** 外部テーマビルダー生成・多色パレットツール化・色覚フィルタ等の周辺機能へ広げない。
  3. **既存ツール（ESLint / Biome / Axe / Lighthouse / 業務 E2E）の劣化コピーをやらない。** 業務ロジック E2E・SEO・パフォーマンス計測・一般構文 Lint には踏み込まず、「操作後に初めて壊れる UI 状態・幾何学・フォーカス・層順・実描画コントラスト」に集中する。
  4. **壊すリスクのある推測ベース一括自動書換えをやらない。** `check --fix` / `lift` は無効を維持し、誤検出 0% の証拠・根本原因帰属・決定論 `delta` 検証で勝つ。
  5. **公式サイトのツールボックス化をやらない。** `kiku.sakimyto.com` は「静止画ツールが見逃す動的破綻を一瞬で撃ち抜く威力」を体感させ、CLI / MCP 導入へ繋ぐショーケースに徹する。
- **深く突き抜ける垂直領域:**
  1. 実ブラウザ操作でしか露呈しない破綻（開状態オーバーレイ、ネスト Escape 連鎖、WCAG 2.2 Focus Not Obscured、実描画コントラスト、キーボード遷移）の **0% 誤検出** 捕捉。
  2. 根本原因グルーピング・ソース行帰属・前回比 `delta` による **最小トークン／1 ターン収束**。
  3. 決定論性・数百 ms 級レイテンシ・形式的証明（不変条件台帳）の裏付け。

---

## 2. 直交 7 `@layer` モデルと 2 モードコンパイル

CSS カスケードの競合をランタイム文字列解析（`tailwind-merge`）で後始末する設計を捨て、7 階層の固定 `@layer` で衝突を構造的に解消する。

```css
@layer kiku.reset, kiku.tokens, kiku.role.base, kiku.role.variant, kiku.layout, kiku.state, kiku.unsafe;
```

- **`kiku.role.*` が所有する属性。** 背景面（`surface`）、文字色（`ink`）、境界線（`border`）、角丸（`radius`）、重なり層（`layer`）、モーション（`motion`）、インタラクション状態。
- **`kiku.layout` が所有する属性。** `flex` / `grid` / `gap` / `w-*` / `p-*` / `md:*` など配置・余白・サイズ。
- **Contract Lock。** `kiku(...)` の末尾引数や配置側からロール所有属性の上書きを試みると `ROLE_PROPERTY_OVERRIDE_FORBIDDEN` でコンパイルエラーとする。

### 2 モードコンパイルと同一 IR の 2 バックエンド

1. **静的畳み込み（0 byte）。** 引数がリテラルの `kiku("button", { variant: "primary", size: "md" }, "w-full")` は AST 変換時に `"k-button k-button--variant-primary k-button--size-md w-full"` へ置換する。
2. **動的バリアント閉集合ルックアップ。** `kiku("button", { variant: isDanger ? "danger" : "primary" }, "w-full")` のように動的式を含む呼び出しのみ極小ヘルパー `__kikuLookup(...)` へ変換する。バリアント集合が閉じているため、静的検査は三項演算子の全分岐を展開して検証できる。
3. **同一 IR `KikuStyleIR` の 2 バックエンド。**
   - **`tailwind-v4` バックエンド（Phase 1 既定）。** `@layer kiku.tokens / kiku.role.* / kiku.state` を生成し、配置クラスは既存 Tailwind v4 へ委譲する。導入摩擦ゼロ。
   - **`kiku-native` バックエンド（Phase 2 / オプトイン実装）。** 使用された配置・レスポンシブクラスを `@layer kiku.layout` へ直接出力し、`tailwindcss` 依存なしのスタンドアロン CSS として動作する。

---

## 3. Dev AST ソースマッピングとトークン逆引き

- **Dev 専用ソース注入。** React 19 で廃止された Fiber `_debugSource` に依存せず、開発モードおよび検証ビルド時のみ `transformSource(..., { devInstrumentation: true })` で全 JSX 開始要素へ `data-kiku-src="rel/path.tsx:line"` を注入する。本番ビルド（`devInstrumentation: false`）では 1 バイトも残らない。
- **ランタイム実描画背景色からの OKLCH 逆引き。** `kiku verify` が `COMPUTED_CONTRAST_FAIL` を検出したとき、実測 `effectiveBg` と `contract.visual.inks` 全件のコントラスト比を算出し、現在の文字色との OKLCH 色差が最小で WCAG AA を満たす具体的なトークン候補（例 `text-ink-secondary (6.8:1)`）を最大 3 件返す。
- **統合コマンド `kiku audit`。** `kiku check` と `kiku verify` を一気通貫で実行し、静的解析が `.kiku/manifest.json` の `staticUnknownContrastNodes` へ委譲したノードの実描画結果を 1 レポートへ統合する。

---

## 4. 実戦 SPA 対応オラクル（`kiku verify`）

Phase 0 の静的 HTML 実証から実戦 SPA へ踏み出すため、5 つの現場保護を組み込む。

1. **条件付き DOM 静止待機（`waitUntilSettled`）。** `[aria-busy="true"]` が存在するか直近 80ms に DOM 変化がある場合のみ最大 600ms 待機する。既に静止した画面では 0ms で通過する。
2. **構造シグネチャ代表サンプリング。** テーブル 50 行などで同一 `data-kiku-src`（または同構造シグネチャ）のトリガーが 3 件以上並ぶ場合、**先頭と末尾の 2 件のみ** を操作検証する。画面下端で見切れる最終行を確実に捕捉しつつレイテンシ上限 2 秒を守る。
3. **6 種別・キーボードナビゲーション検証。** `dialog`（フォーカス侵入・モーダル Trap・Escape 復帰）、`popover`（ビューポート・祖先 `overflow`・5 点層順）、`menu`（`ArrowDown` ハイライト移動の `KEYBOARD_NAV_BROKEN` 検知）、`tabs`（縦のタブリストは `ArrowDown`、横と向き未指定は `ArrowRight`。選択が変わらず、同じリストの別タブにもフォーカスが移らない場合に `KEYBOARD_NAV_BROKEN` を報告）、および HTML Invoker Commands `[commandfor][command]` を標準検証する。
4. **段階閉鎖フォールバック。** `Escape` 後に有限の退場モーションが確認できた場合だけ、最大 350ms 待って閉鎖とフォーカス復帰を再判定する。無限アニメーションは待たず、閉じないオーバーレイに対し `[data-slot="close"]` → 外側クリックで閉鎖を試す。
5. **ダークモード初期描画コントラスト再走査。** `themeSwitchStrategy`（`"class" | "data-theme" | "media"`）に従い、Phase 0 直後にダーク初期コントラストのみを一時切替で再走査して戻す。

ページ全体の検証では、操作前に `prefers-reduced-motion: reduce` を適用し、可視要素でまだ実行中の CSS / Web Animations API のモーションを検査する。静的な `transition` 宣言や終了済みのアニメーションは対象に含めない。

---

## 5. AI 修復収束・スロップ防止・事前コンテキスト

1. **前回比 `delta` 差分返却。** `KikuOracleReport` に `delta: { fixed, remaining, newlyIntroduced }` を持たせ、修正によるリグレッション（モグラ叩き）を 1 ターンで検知させる。
2. **MCP Resource `kiku://contract/compact`（300 トークン以下）。** `kiku context` CLI および MCP Resource で利用可能な `surfaces` / `inks` / `layers` / `motion` / `roles` / `aesthetics` 上限を圧縮配信し、事後修正の前に初回生成精度を上げる。
3. **構造と見た目の規約。** `aesthetics` の基本チェックに加え、指定されたスタイル規約を実ブラウザで検査する。
   - `DEEP_CARD_NESTING`: `maxSurfaceNestingDepth`（既定 2）超えのカード多重入れ子
   - `EXCESSIVE_PRIMARY_CTA`: `maxPrimaryCtaPerViewport`（既定 2）超えの主 CTA 乱立
   - `FLAT_TYPE_HIERARCHY`: `minHeadingBodyRatio`（既定 1.25）未満の見出し・本文サイズ比
   - `EXCESSIVE_PROSE_MEASURE`: `maxProseLineWidthCh`（既定 75）超えの過長本文行
   - `AI_SLOP_PATTERN` は指定された項目だけを検査する。`disallowSplitColorHeading` は画面に描画された H1 の色、`disallowCenteredHero` は見出しの行位置、`maxBadgesPerViewport` は背景または罫線が画面上で見える装飾バッジの数、`maxCardBorderRadiusPx` は本文内のカードの角丸を対象とする。 バッジから最も近い `aria-live` は Shadow DOM やスロットをまたいで調べ、`polite` と `assertive` の通知領域を数えない。単色の文字塗りに加え、位置と色を解決できる線形グラデーションも比較する。字間だけの色を拾わないよう、文字ごとに描画範囲全体の色の幅を求め、どの色を取っても差が残る組み合わせだけを報告する。文字を塗るグラデーションに `normal` 以外の背景ブレンドが効く場合は、合成前の色を比較しない。 文字にクリップした背景は内側の影を重ねた色で比べる。影の境界をまたいで色を確定できない範囲は比較しない。通常の文字色は自身の内側の影より手前に描かれる。色分けと中央揃えは、単色とグラデーションで同じ文字単位の覆い判定を使う。広い字間に遮るものがなくても、文字が見える証拠にはしない。字間の向きが一定でない場合は両端を調べ、覆いを確定できない文字は根拠にしない。背景も文字の位置で確認する。異なる背景上の文字色は直接比較しない。透明な文字や背景と同色の文字は除外する。半透明の単色の覆いを解決できる場合は、文字と下地の両方に合成した色を比べる。疑似要素などの覆いを確定できない点は比較に使わない。縁取りや文字の影がある見出しは判定を控える。フィルター・マスク・ブレンドなどで描画を確定できない要素は、見出し・バッジ・カードの判定対象から外す。カードは背景が塗られるボックスか、見える罫線・影の角丸を測る。カードやバッジの背景に内側の影が重なる場合は、サンプル点の最終色を確認する。カードの元の角はその弧に沿って色が見える場合だけ測る。内側の影でできる別の曲線や、ぼかしで色を確定できない点は元の角の根拠にしない。カードやバッジの塗り・罫線・影を背景と比べるときは、要素と祖先を合成した不透明度を反映する。祖先の背景が対象の位置を実際に塗るかを調べ、対象範囲の背景色が一様と確かめられない場合は警告を控える。祖先の内側の影も、対象範囲を一様に塗る場合は下地色に合成する。影と地色の境界をまたぐ範囲では下地色を確定しない。兄弟要素や祖先の疑似要素の塗りが背後に重なり、背景を変える可能性がある場合も、祖先の色からは判定しない。 祖先の疑似要素が下地と同色でも、対象より背後と確かめられない重なりは判定の根拠にしない。祖先の疑似要素の罫線も下地を変える塗りに含め、罫線の内側だけを調べる場合は元の下地色を使う。疑似要素の影だけが下地に重なる場合も同じ。内側の影の届かない範囲や、外側の影が消える本体の内側は、影で塗られたとみなさない。兄弟要素や祖先の箱の外に伸びる影も調べ、影が重なる点では祖先の背景色だけを根拠にしない。影を描く要素の本体内側は、外側の影が塗られない範囲として扱う。アウトラインの塗りはヒット判定の箱を越えるため、負のオフセットで内側に描かれるものも含めて描画範囲を調べる。 見出し・バッジ・カード自身の内側に描かれるアウトラインも覆いとして扱い、中央の覆われない範囲は判定に使う。外側の影は角ごとに判定する。 影の角丸は広がり（spread）で変わった曲率を測る。ぼかしは可視範囲に反映するが、半径には加えない。重なる影は CSS の順に合成し、背景と見分けられない点や、その影を除いても変化しない点は根拠にしない。別の影のぼかしが重なり合成を確定できない点も使わない。祖先の切り取りと覆いを反映しても、外側の影と背景の色差が残る角だけを根拠にする。背景と同色の兄弟要素でも、影より手前に塗られていれば覆いとして扱う。要素同士の重なりから前後を確かめられない点は根拠にしない。隣り合う角丸が収まらない場合は、CSS と同じ比率で全角を縮めてから判定する。 描画面の短辺の45%以上に達する角はピル形状として除き、残った可視の角のうち最大の半径を報告する。半透明の罫線は、その下に塗られる背景と合成してから下地と比較する。不透明な実線や、合成すると下地との差がなくなる実線で背景の外側が隠れる場合は、内側に残る背景の角丸を使う。 二重罫線の線幅はブラウザに委ねられるため、その線が重なる `border-box` 背景の角は根拠にしない。文字だけにクリップされた背景や、表示結果を確定できない画像レイヤーの下地色は面の根拠に含めない。祖先の背景画像が下地色を覆う場合も、見出しの文字色や装飾面を下地色と比較しない。 背景色を持たない要素や疑似要素でも、`backdrop-filter` が重なる範囲は、見出し・下地・装飾面の元の色を根拠にしない。文字とボックスのクリップが混在する場合はブラウザ間で描画が異なるため、下地色を確定しない。カードの角丸は、ブラウザで角の描画を確認できた場合にだけ報告する。反転や回転で角の位置を特定できないカードは判定しない。 見出しや祖先が反転している場合も、グラデーションと文字の位置を対応づけられないため、色を比較しない。初期画面の下にある候補は短い予算内でスクロールして同じ判定を行い、元の位置に戻す。見出し・バッジ・カードを覆う子の背景は、罫線内とコンテンツ内へのクリップを反映して判定する。子や疑似要素の罫線も覆いとして扱うが、内縁より内側は罫線に隠れているとみなさない。子や疑似要素の影も覆いとして扱う。疑似要素の外側の影は、その箱の外まで覆いを調べ、影が届かない点や、合成しても色差が残る点だけを元の塗りの根拠に使う。兄弟要素の内側の影が下地を変える可能性も調べる。カードが子を切り取る場合も覆いの検査を省略しない。子の不透明な背景や画像が重なり、元の塗りが確認できない点はカードの角の根拠にしない。カードやバッジの背景と罫線は、半透明な子・疑似要素・手前の要素を重ねたあとも下地との差が残る点だけを根拠にする。クリックを通す要素も描画順を調べ、合成が確定しない点は使わない。角丸の罫線は、罫線が塗られる帯で調べる。`::before` と `::after` の覆いも調べる。 `content: url(...)` などで生成した画像が重なる点は、下地や装飾面の元の色を根拠にしない。 通常の文字と疑似要素の文字は、縁取りや影が元の文字の箱の外まで塗ることがある。通常の文字では文字の範囲と効果の広がりを調べる。装飾面や見出しに重なり、元の色を確定できない点は判定の根拠にしない。文字がない場合や透明な効果は除き、クリップが分かる場合はその範囲を使う。 通常の文字塗りも、カード・バッジ・外側の影を確認する点に重なる場合は、元の面が見える根拠にしない。 文字色が透明でも、文字にクリップした背景の色や画像で文字の形が描かれる場合は同じように扱う。見出しでは文字が手前にあるかをブラウザの重なり順で確認する。文字の塗りがヒット判定の箱をはみ出し、順序が確定しない点は使わない。 背後の別の文字が見出しの下地色を変えうる場合も判定を控える。下地と同色で描画効果がない文字や、不透明な背景に隠れる文字は下地を変える根拠にしない。 疑似要素の文字塗りも覆いの候補にする。位置が分かる横書きの単一行はブラウザの文字メトリクスで範囲を見積もり、元の塗りと重なる点は根拠にしない。短いラベルを疑似要素の全面の塗りとはみなさない。 変形や相対位置、負のマージンで移動する文字は、正確な位置が求められなくても覆いの候補に残す。横方向のクリップだけ確定できる場合も、覆いの範囲を狭めるために使う。 太い取り消し線が見出しの文字に重なり、文字色を確定できない場合は判定を控える。線は発生元から通常フローの文字に及ぶが、別のインラインブロックやフロー外の子には引き継がない。 カードやバッジでは、通常の文字と疑似要素が描く太い取り消し線・下線・上線の範囲を、文字色が透明かどうかとは別に見積もる。下線のオフセットと判明したクリップ範囲を考慮し、線と重なる点を装飾面が見える根拠に使わない。 別の要素の下線や上線が見出しに重なる場合はブラウザの描画順も調べる。手前にある線や順序を確定できない線が重なる点は、見出しの色の根拠にしない。 見出し自身や祖先から伝わる下線・上線は、通常の文字塗りの下にあっても文字にクリップした背景を隠せる。背景から色を取る見出しでは、その線と重なる点も根拠にしない。 兄弟の疑似要素も、元の要素の箱を越える描画範囲まで調べる。背後に同じ下地色を塗るだけと確認できた場合は元の色を使い、判断できない重なりでは判定を控える。相対配置や通常フローにある疑似要素でも、塗りの位置を確定できなければ、覆われる可能性のある点を見えている根拠にしない。`pointer-events: none` で操作を通す覆いも、監査中だけブラウザの重なり順に含める。ページのスタイル属性は書き換えない。4 項目は `kiku context` の先頭付近に出力される。
   - `KEYBOARD_NAV_BROKEN`: `menu` / `tabs` の矢印キー操作無反応

---

## 6. 2 層インタラクション展開と 4 パッケージ分割

- **層 1（アダプタ境界・現在完了）。** Base UI、Radix UI、Ark UI / Zag.js、ネイティブ `<dialog>`・`[popover]`・`[commandfor]` を DOM 属性境界で無改造検証する。
- **層 2（`@sakimyto/kiku/primitives`・Phase 1.5〜2）。** React 向けは Base UI、非 React 向けはネイティブ HTML 要素を薄くラップし、`Button` / `Field` / `Dialog` / `Popover` / `Tabs` / `Menu` の 6 プリミティブへレイヤー・モーション・フォーカス規約を初期焼き込みする。

### 採用障壁を下げる公開エントリ境界と配布設計（Phase 3〜11 / `v1.0.0` 実装済み）

`npm install @sakimyto/kiku` で導入する。単一パッケージの複数 ESM エントリポイント（`package.json` `exports`）として境界を分離し、Node.js（`>=20`）と Bun の双方で `dist/*.js` + `dist/*.d.ts` が動作する。

ネイティブ CSS 抽出は、クラスの使用箇所からプロジェクト内の相対 import を追い、関数の戻り値・定数・参照されたプロパティを調べる。特定できない経路は `unresolved` にファイル・行・理由を記録し、`--strict` で終了コード `1` を返す。診断行または直前行の `// kiku-dynamic-ok` は、その箇所を `acknowledged` に移す。CSS の追加は利用者が行う。

| エントリ | 依存方針 | 責務 |
|---|---|---|
| `@sakimyto/kiku`（`.`） | ゼロブラウザ依存 | CLI（`init`, `check`, `verify`, `audit`, `compile`, `typegen`, `context`, `mcp`, `doctor`, `version`）、契約パーサー・コンパイラ（既定 `tailwind-v4` 共存、実験 `kiku-native`）・静的検査・HTML/SARIF レポート生成・MCP stdio サーバー |
| `@sakimyto/kiku/ui` | ゼロ依存・ゼロランタイム | `kiku()`、`createKiku()`（`defaultVariants` / `compoundVariants` / `typegen` による厳格型推論）、`__kikuLookup` |
| `@sakimyto/kiku/vite` | ゼロ外部プラグイン依存 | `virtual:kiku.css`、`treeShake`、`scope`、Dev 時 `data-kiku-src` 注入、Prod 静的畳み込み、HMR 無効化 |
| `@sakimyto/kiku/oracle` | optional peer `playwright-core`（遅延ロード） | `KikuOracleEngine`（`verify`・複数ルート `verifyRoutes`・`--budget`・終了コード `0/1/2/3`） |

---

## 7. 統一 `InvariantId -> ViolationCode[]` 対応表（18 不変条件）

| `InvariantId` | `ViolationCode` |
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
| `aesthetics-no-deep-card-nesting` | `DEEP_CARD_NESTING` |
| `aesthetics-primary-cta-budget` | `EXCESSIVE_PRIMARY_CTA` |
| `aesthetics-type-hierarchy` | `FLAT_TYPE_HIERARCHY` |
| `aesthetics-prose-measure` | `EXCESSIVE_PROSE_MEASURE` |
| `aesthetics-no-ai-slop` | `AI_SLOP_PATTERN` |
| `keyboard-navigation-works` | `KEYBOARD_NAV_BROKEN` |
