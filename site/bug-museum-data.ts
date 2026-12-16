import type { StaticDiagnosticCode, ViolationCode } from "../src/types.ts";

type Copy = { en: string; ja: string };
type Diagnostic = StaticDiagnosticCode | ViolationCode;

export interface BugExhibit {
  id: string;
  number: number;
  category: "runtime" | "static";
  /** UNRESPONSIVE_TRIGGER is a museum identifier only. */
  code: Diagnostic | "UNRESPONSIVE_TRIGGER";
  diagnosticCode: Diagnostic | null;
  readonly shortLabel: { readonly en: string; readonly ja: string };
  title: Copy;
  whyMissed: Copy;
  measuredBefore: Copy;
  measuredAfter: Copy;
  diffBefore: string;
  diffAfter: string;
  aiFixPrompt: Copy;
  brokenDoc: string;
  fixedDoc: string;
}

const pair = (en: string, ja: string): Copy => ({ en, ja });

// Every inline script emitted into a sandboxed exhibit doc. build.ts turns
// these into sha256 script-src hashes for the site-wide Content-Security-Policy.
export const exhibitScripts = new Set<string>();

function doc(title: string, markup: string, css = "", script = "") {
  if (script) exhibitScripts.add(script);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>
*{box-sizing:border-box}body{margin:0;background:#f5f1e7;color:#332e27;font:15px/1.45 system-ui,sans-serif}
main{position:relative;max-width:375px;min-height:180px;margin:auto;padding:18px}
h2{font:normal 24px/1.1 Georgia,serif;margin:0 0 14px}
button,summary,label{cursor:pointer}button,.tile,dialog{font:inherit;color:inherit;background:#fffdf8;border:1px solid #988976;border-radius:5px;padding:7px 12px}
button:focus-visible,input:focus-visible,summary:focus-visible{outline:3px solid #934421;outline-offset:2px}
p{margin:6px 0}output{display:block;color:#73401f}.tile{display:block}
${css}</style></head><body><main><h2>${title}</h2>${markup}</main><script>${script}</script></body></html>`;
}

type ExhibitInput = Omit<BugExhibit, "brokenDoc" | "fixedDoc" | "diagnosticCode"> & {
  render: (change: string, fixed: boolean) => string;
};

function exhibit({ render, ...data }: ExhibitInput): BugExhibit {
  return {
    ...data,
    diagnosticCode: data.code === "UNRESPONSIVE_TRIGGER" ? null : data.code,
    brokenDoc: render(data.diffBefore, false),
    fixedDoc: render(data.diffAfter, true),
  };
}

const closeButton = '<button id="closeBtn" aria-label="Close drawing">×</button>';

export const BUG_MUSEUM: readonly BugExhibit[] = [
  exhibit({
    id: "viewport-clipping", number: 1, category: "runtime", code: "VIEWPORT_CLIPPING",
    shortLabel: pair("01 Clipping", "01 はみ出し"),
    title: pair("A menu beyond the edge", "画面からはみ出すメニュー"),
    whyMissed: pair("A closed menu in a desktop snapshot hides its mobile bounds.", "PCでメニューを閉じた画像には、スマホで開いたときの右端が写らない。"),
    measuredBefore: pair("Right edge at 447 px in 375 px", "幅375pxの画面で右端が447px"),
    measuredAfter: pair("Right edge at 359 px in 375 px", "幅375pxの画面で右端が359px"),
    diffBefore: ".menu { right: -72px; }", diffAfter: ".menu { right: 16px; }",
    aiFixPrompt: pair("Anchor the menu inside the viewport.\nOpen it at 375 px and measure the right inset.", "メニューを画面内の右端に揃えて。\n幅375pxで開き、右端の余白を測って。"),
    render: css => doc("Floor plans", '<button id="trigger" aria-expanded="true" aria-controls="menu">Drawings ▾</button><div id="menu" class="tile menu">Ground floor · 01</div>', ".menu{position:absolute;top:98px;width:158px}" + css, 'trigger.onclick=()=>{menu.hidden=!menu.hidden;menu.style.display=menu.hidden?"none":"block";trigger.setAttribute("aria-expanded",String(!menu.hidden))}'),
  }),
  exhibit({
    id: "computed-contrast", number: 2, category: "runtime", code: "COMPUTED_CONTRAST_FAIL",
    shortLabel: pair("02 Contrast", "02 コントラスト"),
    title: pair("The vanishing caption", "薄すぎるキャプション"),
    whyMissed: pair("The label exists in the DOM even when its pixels barely differ from the card.", "文字がカードに溶け込んでも、DOMにはラベルが残る。"),
    measuredBefore: pair("Caption 2.10:1 < 4.5:1", "文字の対比 2.10:1（基準4.5:1）"),
    measuredAfter: pair("Caption 6.90:1 ≥ 4.5:1", "文字の対比 6.90:1（基準4.5:1）"),
    diffBefore: "small { color: #b3b3b3; }", diffAfter: "small { color: #5a5a5a; }",
    aiFixPrompt: pair("Darken the caption on its white card.\nVerify at least 4.5:1 using computed colors.", "白いカード上の注記を濃くして。\n計算済みの色で4.5:1以上か確かめて。"),
    render: css => doc("Material sample", '<details class="tile" open><summary>Travertine</summary><small>Honed finish · Sample 08</small></details>', ".tile{background:white}small{font-size:14px}" + css),
  }),
  exhibit({
    id: "focus-escape", number: 3, category: "runtime", code: "FOCUS_TRAP_ESCAPE",
    shortLabel: pair("03 Focus", "03 フォーカス"),
    title: pair("Tab slips behind the dialog", "Tabがダイアログの裏へ抜ける"),
    whyMissed: pair("A backdrop can look modal while the keyboard still reaches the page.", "背景が暗くても、Tabキーが裏のボタンに届くかは画像では分からない。"),
    measuredBefore: pair("1 background button reachable", "裏のボタン1個にTabが届く"),
    measuredAfter: pair("0 background buttons reachable", "裏でTabが届くボタンは0個"),
    diffBefore: "sheet.show();", diffAfter: "sheet.showModal();",
    aiFixPrompt: pair("Open the dialog with showModal().\nCycle Tab, then press Escape and check focus returns.", "showModal()で開いて。\nTabで一巡し、Escで閉じて元のボタンに戻るか確認して。"),
    render: change => doc("Drawing review", '<button id="launch">Review drawing</button><dialog id="sheet" aria-label="Drawing review"><p>Try Tab twice.</p><button id="dismiss">Close review</button></dialog>', 'dialog{position:absolute;inset:52px 12px auto auto;margin:0;box-shadow:0 0 0 150vmax #382c2429}dialog::backdrop{background:#382c2429}', `launch.onclick=()=>{${change}};dismiss.onclick=()=>sheet.close();launch.focus();launch.click();`),
  }),
  exhibit({
    id: "tap-target", number: 4, category: "runtime", code: "TAP_TARGET_TOO_SMALL",
    shortLabel: pair("04 Tap size", "04 タップ領域"),
    title: pair("A close button for fingertips", "指で押しにくい閉じるボタン"),
    whyMissed: pair("A unit test can click the center of even the smallest target.", "クリックテストは、どれほど小さいボタンでも中心を押せる。"),
    measuredBefore: pair("Target 24 × 24 px", "タップ領域 24 × 24px"),
    measuredAfter: pair("Target 44 × 44 px", "タップ領域 44 × 44px"),
    diffBefore: "#closeBtn { width: 24px; height: 24px; }", diffAfter: "#closeBtn { width: 44px; height: 44px; }",
    aiFixPrompt: pair("Keep the glyph and enlarge its button to 44 × 44 px.\nMeasure the clickable box on mobile.", "記号はそのまま、ボタンを44×44pxに広げて。\nスマホで押せる領域の幅と高さを測って。"),
    render: css => doc("Drawing detail", '<div class="tile">Elevation A '+closeButton+'</div><output id="result"></output>', '.tile{display:flex;align-items:center;justify-content:space-between}#closeBtn{padding:0}'+css, 'closeBtn.onclick=()=>{closeBtn.parentElement.remove();result.textContent="Drawing closed."}'),
  }),
  exhibit({
    id: "occluded-cta", number: 5, category: "runtime", code: "OVERLAY_OCCLUDED",
    shortLabel: pair("05 Overlap", "05 ボタン被り"),
    title: pair("The submit button under glass", "送信ボタンに重なるバー"),
    whyMissed: pair("A DOM assertion finds Submit even when another layer receives the tap.", "DOMで送信ボタンを見つけても、タップを受け取るのは手前のバーかもしれない。"),
    measuredBefore: pair("Submit center: 0 of 1 taps received", "送信ボタン中心へのタップ成功 0/1回"),
    measuredAfter: pair("Submit center: 1 of 1 taps received", "送信ボタン中心へのタップ成功 1/1回"),
    diffBefore: ".submit-panel { bottom: 12px; }", diffAfter: ".submit-panel { bottom: 60px; }",
    aiFixPrompt: pair("Reserve space above the floating status bar.\nHit-test the submit button at its center.", "送信パネルを固定バーの上に収めて。\nボタンの中心でタップ先を確かめて。"),
    render: css => doc("Plan approval", '<output id="result">Awaiting approval</output><div class="submit-panel"><button id="submitPlan">Submit plan</button></div><aside>Drawing tools</aside>', '.submit-panel,aside{position:absolute;left:18px;right:18px}aside{bottom:12px;height:40px;padding:8px 14px;text-align:right;background:#dacbb9ec;border:1px solid #988976;border-radius:5px}'+css, 'submitPlan.onclick=()=>result.textContent="Plan submitted"'),
  }),
  exhibit({
    id: "horizontal-overflow", number: 6, category: "runtime", code: "HORIZONTAL_SCROLL",
    shortLabel: pair("06 Overflow", "06 横はみ出し"),
    title: pair("One line widens the page", "コード1行で横に伸びる画面"),
    whyMissed: pair("A wide snapshot fits the drawing register without exercising mobile scroll.", "広い画面では図面台帳が収まり、スマホの横スクロールを見逃す。"),
    measuredBefore: pair("At 375 px: page width 618 px", "幅375pxでページ幅618px"),
    measuredAfter: pair("At 375 px: page width 375 px", "幅375pxでページ幅375px"),
    diffBefore: ".register { overflow-x: visible; }", diffAfter: ".register { overflow-x: auto; }",
    aiFixPrompt: pair("Contain horizontal scrolling inside the register.\nCheck the page width at 375 px.", "横スクロールを台帳の中に収めて。\n幅375pxでページ全体の幅を測って。"),
    render: css => doc("Drawing register", '<div class="register" tabindex="0" aria-label="Drawing register"><code class="tile">A–102　/　WEST ELEVATION　/　REVISION 04　/　ISSUED</code></div>', 'code{width:600px;white-space:nowrap}'+css),
  }),
  exhibit({
    id: "text-truncation", number: 7, category: "runtime", code: "TEXT_OVERFLOW_CLIP",
    shortLabel: pair("07 Text cut", "07 文字切れ"),
    title: pair("Half a line is missing", "最終行が半分しか見えない"),
    whyMissed: pair("The text assertion reads both lines even when the card paints only part of one.", "テキスト検査では、枠の外で切れた行も全文を取得できる。"),
    measuredBefore: pair("40 px of text in 30 px: 10 px clipped", "本文40pxのうち10pxが欠ける"),
    measuredAfter: pair("40 px of text in 40 px: 0 px clipped", "本文40pxを表示、欠けは0px"),
    diffBefore: ".note { height: 30px; overflow: hidden; }", diffAfter: ".note { height: auto; }",
    aiFixPrompt: pair("Let the note grow with its contents.\nExpand the card and verify both lines fit.", "注記の高さを内容に合わせて。\nカードを開き、2行とも収まるか確かめて。"),
    render: css => doc("Site note", '<details class="tile" open><summary>Field report</summary><div class="note">West stair<br>Handrail pending</div></details>', '.note{line-height:20px}'+css),
  }),
  exhibit({
    id: "unresponsive-trigger", number: 8, category: "runtime", code: "UNRESPONSIVE_TRIGGER",
    shortLabel: pair("08 Dead click", "08 無反応"),
    title: pair("Click with no reply", "押しても開かない図面一覧"),
    whyMissed: pair("A click spy records the press even if the panel stays shut (no dedicated kiku code).", "クリック記録にはパネルの開閉が残らない（kikuの専用診断コードなし）。"),
    measuredBefore: pair("1 click → 0 open panels", "1クリックで開くパネルは0個"),
    measuredAfter: pair("1 click → 1 open panel", "1クリックでパネルが1個開く"),
    diffBefore: "toggle.onclick = () => {};", diffAfter: 'toggle.onclick = () => {\n  plans.hidden = !plans.hidden;\n  toggle.setAttribute("aria-expanded", String(!plans.hidden));\n};',
    aiFixPrompt: pair("Connect the disclosure to its panel and aria-expanded.\nClick twice and verify both state transitions.", "一覧の開閉とaria-expandedを同期して。\n2回押して、開くときと閉じるときの両方を確認して。"),
    render: js => doc("Plan index", '<button id="toggle" aria-expanded="false" aria-controls="plans">View drawings ▾</button><p id="plans" hidden>01 · Ground floor<br>02 · Mezzanine</p>', '', js),
  }),
  exhibit({
    id: "reduced-motion", number: 9, category: "runtime", code: "REDUCED_MOTION_IGNORED",
    shortLabel: pair("09 Motion", "09 モーション"),
    title: pair("The wheel that never rests", "止まらない進捗リング"),
    whyMissed: pair("A still frame captures neither rotation nor the system motion preference.", "静止画には回転の速さも、動きを減らす設定も写らない。"),
    measuredBefore: pair("Reduced motion: 1 turn/s", "視差効果を減らす設定で毎秒1回転"),
    measuredAfter: pair("Reduced motion: 0 turns/s", "同じ設定で毎秒0回転"),
    diffBefore: ".wheel { animation: spin 1s linear infinite; }", diffAfter: ".wheel { animation: spin 1s linear infinite; }\n@media (prefers-reduced-motion: reduce) { .wheel { animation: none; } }",
    aiFixPrompt: pair("Stop the rotation when reduced motion is requested.\nEmulate reduce and check for zero active animations.", "動きを減らす設定では回転を止めて。\n設定を再現し、実行中のアニメーションが0件か確認して。"),
    render: (css, fixed) => doc("Plotter queue", '<label><input id="reduce" type="checkbox" checked> Preview reduced motion</label><p><span class="wheel"></span> Plotting sheet A2</p>', '.wheel{display:inline-block;width:26px;height:26px;vertical-align:middle;border:4px solid #dbcdbd;border-top-color:#784126;border-radius:50%}@keyframes spin{to{transform:rotate(360deg)}}'+css+(fixed?'main:has(#reduce:checked) .wheel{animation:none}':'')),
  }),
  exhibit({
    id: "zindex-arms-race", number: 10, category: "static", code: "RAW_ZINDEX_FORBIDDEN",
    shortLabel: pair("10 Z-index", "10 重なり順"),
    title: pair("A tooltip above the backdrop", "幕の前に残るツールチップ"),
    whyMissed: pair("Tests that open each layer alone never compare their stacking order.", "レイヤーを一枚ずつ開くテストでは、重なったときの順序が分からない。"),
    measuredBefore: pair("Popover 9999 > backdrop 20", "ポップオーバー9999 > 背景幕20"),
    measuredAfter: pair("Popover 10 < backdrop 20", "ポップオーバー10 < 背景幕20"),
    diffBefore: '<aside class="z-[9999]">Saved view</aside>', diffAfter: '<aside class="layer-popover">Saved view</aside>',
    aiFixPrompt: pair("Use the contract popover layer below the modal.\nOpen both and verify the backdrop covers the tooltip.", "モーダルより低い契約レイヤーを使って。\n両方を開き、背景幕がツールチップを覆うか確認して。"),
    render: markup => doc("Perspective", markup+'<div id="shade"><button id="switcher">Close preview</button></div><button id="again">Open preview</button>', 'aside{position:absolute;top:62px;left:18px;background:#f6b786;padding:5px}aside[class="z-[9999]"]{z-index:9999}.layer-popover{z-index:10}#shade{position:absolute;inset:42px 8px 8px;z-index:20;background:#5c5148d9;text-align:right;padding:12px}#again{margin-top:48px}', 'switcher.onclick=()=>shade.hidden=true;again.onclick=()=>shade.hidden=false'),
  }),
  exhibit({
    id: "conflicting-utilities", number: 11, category: "static", code: "CONFLICTING_UTILITY",
    shortLabel: pair("11 Conflict", "11 クラス競合"),
    title: pair("Two layouts, one winner", "同時に指定した二つのレイアウト"),
    whyMissed: pair("Both utility names survive a class assertion while the cascade chooses one.", "クラス名の検査には両方残るが、ブラウザが採用するレイアウトは一つだけ。"),
    measuredBefore: pair("2 display utilities per state", "各状態にdisplay指定が2個"),
    measuredAfter: pair("1 display utility per state", "各状態にdisplay指定が1個"),
    diffBefore: 'className="flex block hover:flex hover:grid"', diffAfter: 'className="flex hover:grid"',
    aiFixPrompt: pair("Keep one display utility per variant.\nVerify the default row and the two-column hover grid.", "各状態のdisplay指定を一つにして。\n通常は横一列、ホバー時は2列になるか確認して。"),
    render: change => doc("Sheet sequence", '<div '+change.replace("className=", "class=")+'><span>A1</span><span>A2</span><span>A3</span></div>', '.flex{display:flex}.block{display:block}.hover\\:flex:hover{display:flex}.hover\\:grid:hover{display:grid}main>div{gap:6px;grid-template-columns:1fr 1fr}span{display:block;background:#e4d6c4;border:1px solid #ad9580;padding:6px 12px}'),
  }),
  exhibit({
    id: "inert-css", number: 12, category: "static", code: "INVALID_CSS_INERT_PROP",
    shortLabel: pair("12 Inert CSS", "12 無効CSS"),
    title: pair("A gap that measures zero", "余白を指定しても0px"),
    whyMissed: pair("A class snapshot preserves gap-4 even when block layout ignores the gap.", "クラスの記録にgap-4が残っても、ブロック配置では余白が付かない。"),
    measuredBefore: pair("Gap between swatches: 0 px", "見本の間隔 0px"),
    measuredAfter: pair("Gap between swatches: 16 px", "見本の間隔 16px"),
    diffBefore: 'class="block gap-4 items-center"', diffAfter: 'class="flex gap-4 items-center"',
    aiFixPrompt: pair("Make the swatch group a flex container.\nMeasure a 16 px gap between the chips.", "見本の親をflexにして。\nチップ間の距離が16pxか測って。"),
    render: change => doc("Finish palette", '<div '+change+'><span>Clay</span><span>Oak</span></div>', '.block{display:block}.flex{display:flex}.gap-4{gap:16px}.items-center{align-items:center}span{display:block;padding:6px 12px;background:#e2bc9d}span+span{background:#dbcbad}'),
  }),
  exhibit({
    id: "color-role-misuse", number: 13, category: "static", code: "COLOR_ROLE_MISUSE",
    shortLabel: pair("13 Role swap", "13 色ロール誤用"),
    title: pair("Dark mode turns the card white", "ダークモードで白くなるカード"),
    whyMissed: pair("A light-theme snapshot never exercises the dark surface and ink tokens.", "ライトテーマだけの画像には、ダーク用の面色と文字色が現れない。"),
    measuredBefore: pair("2 swapped color roles", "面色と文字色の誤用が2件"),
    measuredAfter: pair("0 swapped color roles", "面色と文字色の誤用は0件"),
    diffBefore: 'class="bg-ink-primary text-surface-card"', diffAfter: 'class="bg-surface-card text-ink-primary"',
    aiFixPrompt: pair("Apply surface tokens to surfaces and ink tokens to type.\nSwitch themes and check the card against its canvas.", "背景には面色、文字には文字色のトークンを使って。\nテーマを切り替え、カードと周囲の色を確認して。"),
    render: change => doc("Studio palette", '<label><input type="checkbox" checked> Dark mode</label><article '+change+'>Limestone · Interior finish</article>', 'main{--ink:#302d28;--surface:#fffdf8}main:has(:checked){--ink:#fffdf8;--surface:#302d28;background:#24221e;color:white}article{padding:14px;margin-top:10px;border:1px solid #94877a;border-radius:6px}.bg-ink-primary{background:var(--ink)}.text-surface-card{color:var(--surface)}.bg-surface-card{background:var(--surface)}.text-ink-primary{color:var(--ink)}'),
  }),
  exhibit({
    id: "grid-balance", number: 14, category: "runtime", code: "UNBALANCED_GRID_ROW",
    shortLabel: pair("14 Grid balance", "14 グリッド崩れ"),
    title: pair("A two-column grid that sags", "2列グリッドで片側だけ浮くカード"),
    whyMissed: pair("Every card has valid CSS and passes DOM assertions while the row breaks alignment.", "各カードのCSSやDOM検査は通っても、2列に並べた瞬間に高さと余白が崩れる。"),
    measuredBefore: pair("Row height delta: 74 px (align-items: start)", "行内の高さ差 74px（align-items: start）"),
    measuredAfter: pair("Row height delta: 0 px (stretched & aligned)", "行内の高さ差 0px（高さと下端が揃う）"),
    diffBefore: ".cards { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; align-items: start; }",
    diffAfter: ".cards { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; align-items: stretch; }\n.cards article { display: flex; flex-direction: column; }\n.cards a { margin-top: auto; }",
    aiFixPrompt: pair("Stretch paired grid cards to a shared height and pin their footers to the same baseline.\nVerify UNBALANCED_GRID_ROW is 0 on desktop.", "2列グリッドのカード高さを揃え、下端リンクのベースラインを一致させて。\nデスクトップで UNBALANCED_GRID_ROW が0件か確認して。"),
    render: css => doc("Room schedule", '<div class="cards"><article class="tile"><strong>Lobby</strong><p>Short note.</p><a href="#a">Inspect →</a></article><article class="tile"><strong>Atrium</strong><p>Double-height glazing with acoustic oak baffles and daylight louvers.</p><a href="#b">Inspect →</a></article></div>', '.cards article p{font-size:13px;margin:4px 0 8px}.cards a{color:#73401f;font-size:13px}'+css),
  }),
  exhibit({
    id: "broken-media", number: 15, category: "runtime", code: "BROKEN_MEDIA",
    shortLabel: pair("15 Media ratio", "15 画像崩れ"),
    title: pair("A photo stretched out of shape", "縦横比が潰れたプレビュー画像"),
    whyMissed: pair("An img element with a valid src passes network checks even when CSS squashes its aspect ratio.", "画像URLの読み込みが成功しても、CSSで縦横比が歪んでいるかは通信ログに出ない。"),
    measuredBefore: pair("2.50x distortion (object-fit: fill)", "縦横比 2.50 倍の歪み（object-fit: fill）"),
    measuredAfter: pair("1.00x natural proportion (object-fit: cover)", "縦横比 1.00 倍（object-fit: cover）"),
    diffBefore: ".thumb { width: 100%; height: 120px; object-fit: fill; }",
    diffAfter: ".thumb { width: 100%; height: 120px; object-fit: cover; }",
    aiFixPrompt: pair("Preserve the image aspect ratio with object-fit: cover.\nVerify naturalWidth > 0 and BROKEN_MEDIA is 0.", "object-fit: cover で画像の縦横比を保って。\nnaturalWidth > 0 かつ BROKEN_MEDIA が0件か確認して。"),
    render: css => doc("Facade photo", `<img class="thumb" alt="Elevation circle" src="data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><rect width="120" height="120" fill="#e4d6c4"/><circle cx="60" cy="60" r="40" fill="#934421"/><rect x="46" y="46" width="28" height="28" fill="#fffdf8"/></svg>')}">`, '.thumb{display:block;border:1px solid #988976;border-radius:6px}'+css),
  }),
  exhibit({
    id: "touch-crowding", number: 16, category: "runtime", code: "TOUCH_TARGET_CROWDING",
    shortLabel: pair("16 Touch gap", "16 ボタン密集"),
    title: pair("Tiny actions packed shoulder to shoulder", "誤タップを誘う密集ボタン"),
    whyMissed: pair("Each button can be clicked programmatically even when 1 px separates Save from Delete.", "保存と削除の間が1pxしかなくても、テストコードは1ピクセル単位で正確に押せる。"),
    measuredBefore: pair("28 px controls · 1 px gap (< 4 px)", "28px のボタン間隔 1px（基準 4px）"),
    measuredAfter: pair("28 px controls · 8 px gap (≥ 4 px)", "28px のボタン間隔 8px（基準 4px）"),
    diffBefore: ".actions { display: flex; gap: 1px; }",
    diffAfter: ".actions { display: flex; gap: 8px; }",
    aiFixPrompt: pair("Separate undersized adjacent controls by at least 4 px (or size them to 44 px) to meet WCAG 2.2 SC 2.5.8.\nVerify TOUCH_TARGET_CROWDING is 0.", "小さな隣接ボタンの間隔を4px以上空けるか44px以上にして WCAG 2.2 SC 2.5.8 を満たして。\nTOUCH_TARGET_CROWDING が0件か確認して。"),
    render: css => doc("Layer tools", '<div class="actions"><button id="a1" aria-label="Pin">P</button><button id="a2" aria-label="Edit">E</button><button id="a3" aria-label="Delete">×</button></div><output id="out">Tap an action</output>', '.actions button{width:28px;height:28px;padding:0;line-height:26px;text-align:center}'+css, 'a1.onclick=()=>out.textContent="Pinned";a2.onclick=()=>out.textContent="Editing";a3.onclick=()=>out.textContent="Deleted"'),
  }),
  exhibit({
    id: "missing-accessible-name", number: 17, category: "runtime", code: "MISSING_ACCESSIBLE_NAME",
    shortLabel: pair("17 Icon label", "17 ラベル欠落"),
    title: pair("Icon button silent to screen readers", "読み上げ名がないアイコンボタン"),
    whyMissed: pair("The SVG icon looks obvious visually, so screenshots look fine while assistive tech hears an unnamed button.", "SVGアイコンは見た目で分かるためスクリーンショットは問題なく見えるが、支援技術には名前が空のまま伝わる。"),
    measuredBefore: pair("Accessible name: \"\" (unlabeled control)", "アクセシブル名: \"\"（ラベル欠落）"),
    measuredAfter: pair("Accessible name: \"Close panel\" (WCAG 4.1.2)", "アクセシブル名: \"Close panel\"（WCAG 4.1.2 適合）"),
    diffBefore: '<button id="x"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg></button>',
    diffAfter: '<button id="x" aria-label="Close panel"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg></button>',
    aiFixPrompt: pair("Give every icon-only button, input, and image an explicit accessible name (aria-label, <label>, or alt).\nVerify MISSING_ACCESSIBLE_NAME is 0.", "アイコンのみのボタン・入力欄・画像に明示的なアクセシブル名（aria-label / label / alt）を付けて。\nMISSING_ACCESSIBLE_NAME が0件か確認して。"),
    render: html => doc("Panel header", `<div class="hdr"><span>Release notes</span>${html}</div><output id="out">Announced name: </output>`, '.hdr{display:flex;justify-content:space-between;align-items:center;padding:8px 10px;border:1px solid #988976;border-radius:6px}#x{width:36px;height:36px;display:grid;place-items:center}svg{width:16px;height:16px;stroke:currentColor;fill:none;stroke-width:2}', 'const b=document.getElementById("x");const n=b.getAttribute("aria-label")||"(empty)";out.textContent="Screen reader announces: button "+n;b.onclick=()=>out.textContent="Clicked: "+n'),
  }),
  exhibit({
    id: "broken-aria-reference", number: 18, category: "runtime", code: "BROKEN_ARIA_REFERENCE",
    shortLabel: pair("18 Broken ARIA", "18 壊れた参照"),
    title: pair("Label and hint wired to a typo ID", "存在しない ID を指す ARIA 参照"),
    whyMissed: pair("The form renders identically on screen even when aria-describedby or label[for] points at a renamed ID.", "ID をリネームして aria-describedby や label[for] が切れても、見た目は1ピクセルも変わらない。"),
    measuredBefore: pair("aria-describedby=\"pwd-hint\" → null (dangling ref)", "aria-describedby=\"pwd-hint\" → 該当要素なし"),
    measuredAfter: pair("aria-describedby=\"password-hint\" → 1 unique target", "aria-describedby=\"password-hint\" → 一意の要素に一致"),
    diffBefore: 'aria-describedby="pwd-hint"',
    diffAfter: 'aria-describedby="password-hint"',
    aiFixPrompt: pair("Fix dangling or duplicated IDs referenced by aria-labelledby, aria-describedby, aria-controls, and <label for>.\nVerify BROKEN_ARIA_REFERENCE is 0.", "aria-labelledby / aria-describedby / aria-controls / label[for] が一意の実在IDを指すように修正して。\nBROKEN_ARIA_REFERENCE が0件か確認して。"),
    render: attr => doc("API key form", `<label for="api-key">API token</label><input id="api-key" type="text" ${attr} placeholder="kiku_live_..." /><p id="password-hint">Rotated every 90 days.</p><output id="out"></output>`, 'label{display:block;font-weight:600;margin-bottom:4px}input{width:100%;padding:6px 8px;border:1px solid #988976;border-radius:6px}p{font-size:12px;margin:6px 0}', 'const i=document.getElementById("api-key");const ref=i.getAttribute("aria-describedby");const el=ref&&document.getElementById(ref);out.textContent=el?"Resolved description: "+el.textContent:"Broken ref: #"+ref+" not found"'),
  }),
  exhibit({
    id: "nested-interactive", number: 19, category: "runtime", code: "NESTED_INTERACTIVE",
    shortLabel: pair("19 Nested button", "19 入れ子ボタン"),
    title: pair("A button trapped inside a card link", "リンクの中に埋まったボタン"),
    whyMissed: pair("The button looks sharp on screen, but clicking it triggers the outer link and violates HTML5 interactive content rules.", "見た目は綺麗なカードでも、内側のボタンを押すと外側のリンク遷移まで発火し、HTML5・支援技術ともに破綻する。"),
    measuredBefore: pair("<button> nested inside <a href> (invalid HTML5)", "<a href> 内に <button> が入れ子（HTML5 違反）"),
    measuredAfter: pair("Sibling link + button (0 nested controls)", "リンクとボタンを兄弟配置（入れ子 0 件）"),
    diffBefore: '<a id="card" href="#plan" class="card"><strong>Studio Plan</strong><button id="buy" type="button">Upgrade</button></a>',
    diffAfter: '<div class="card"><a id="card" href="#plan"><strong>Studio Plan</strong></a><button id="buy" type="button">Upgrade</button></div>',
    aiFixPrompt: pair("Move the <button> outside the <a href> so interactive controls are siblings rather than nested.\nVerify NESTED_INTERACTIVE is 0.", "<button> を <a href> の外へ出し、操作要素を入れ子にせず兄弟配置にして。\nNESTED_INTERACTIVE が0件か確認して。"),
    render: markup => doc("Plan card", `${markup}<output id="out">Click Upgrade</output>`, '.card{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:10px;border:1px solid #988976;border-radius:6px;text-decoration:none;color:inherit}#buy{min-height:36px;padding:0 12px}', 'let ev,log=[];const hit=(e,n)=>{if(ev!==e){ev=e;log=[]}log.push(n);out.textContent="Triggered: "+log.join(" + ")};const c=document.getElementById("card"),b=document.getElementById("buy");c.onclick=(e)=>{e.preventDefault();hit(e,"link")};b.onclick=(e)=>hit(e,"button")'),
  }),
  exhibit({
    id: "invalid-aria-state", number: 20, category: "runtime", code: "INVALID_ARIA_STATE",
    shortLabel: pair("20 Invalid ARIA", "20 不正な ARIA"),
    title: pair("aria-expanded=\"yes\" silently ignored", "aria-expanded=\"yes\" が無視される"),
    whyMissed: pair("Browsers never throw on invalid ARIA tokens like \"yes\", \"1\", or \"active\", so tests pass while assistive tech drops the state.", "\"yes\" や \"1\" など不正な ARIA 値はブラウザがエラーを出さず無視するため、見た目もテストも通ったまま支援技術に状態が伝わらない。"),
    measuredBefore: pair("aria-expanded=\"yes\" (invalid WAI-ARIA 1.2 token)", "aria-expanded=\"yes\"（WAI-ARIA 1.2 規格外）"),
    measuredAfter: pair("aria-expanded=\"true\" (valid boolean state)", "aria-expanded=\"true\"（規格適合の真偽値）"),
    diffBefore: 'aria-expanded="yes"',
    diffAfter: 'aria-expanded="true"',
    aiFixPrompt: pair("Replace invalid ARIA token values (yes/no/1/0/active) with valid WAI-ARIA 1.2 tokens (true/false).\nVerify INVALID_ARIA_STATE is 0.", "yes/1/active などの不正な ARIA 値を WAI-ARIA 1.2 準拠の true/false に直して。\nINVALID_ARIA_STATE が0件か確認して。"),
    render: attr => doc("Filter toggle", `<button id="tgl" type="button" ${attr}>Filters</button><output id="out"></output>`, '#tgl{min-height:36px;padding:0 12px}', 'const v=document.getElementById("tgl").getAttribute("aria-expanded");const ok=v==="true"||v==="false";out.textContent=ok?"Valid WAI-ARIA state: aria-expanded="+v:"Ignored by screen readers: invalid token \\""+v+"\\""'),
  }),
];

/** Runnable HTML specimens for runtime exhibits that reproduce live in Studio's 12-check real-browser auditor. */
const STUDIO_RUNTIME_SPECIMENS: Readonly<Record<string, string>> = {
  "viewport-clipping":
    '<div style="position:relative;height:110px"><div id="menu" role="menu" style="position:fixed;right:-72px;top:16px;width:160px;padding:12px;background:#ffffff;border:1px solid #cccccc">Clipped menu</div></div>',
  "computed-contrast":
    '<section class="bg-[#ffffff] p-4"><p id="hint" class="text-[#b3b3b3]">Low-contrast helper text</p></section>',
  "tap-target":
    '<button id="closeBtn" type="button" style="width:24px;height:24px;padding:0;font-size:12px">×</button>',
  "occluded-cta":
    '<div style="position:relative;height:120px"><button id="submit" type="button" style="position:fixed;bottom:16px;left:16px;z-index:1">Submit order</button><div style="position:fixed;bottom:0;left:0;right:0;height:64px;z-index:10;background:#185044;color:#ffffff;padding:12px">Cookie banner</div></div>',
  "horizontal-overflow":
    '<div style="width:1200px;padding:16px;background:#ffffff;border:1px solid #cccccc">Wide uncontained block causing horizontal overflow</div>',
  "missing-accessible-name":
    '<button id="close-icon" type="button"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="2"/></svg></button>',
  "broken-media":
    '<img id="hero" src="data:image/svg+xml,not-an-svg" alt="Hero preview" width="160" height="90" />',
  "broken-aria-reference":
    '<label for="pwd">Password</label><input id="pwd" type="password" aria-describedby="pwd-hint" />',
  "nested-interactive":
    '<div id="card" role="button" tabindex="0" style="padding:12px;border:1px solid #cccccc"><strong>Studio Plan</strong> <button id="buy" type="button">Upgrade</button></div>',
  "invalid-aria-state":
    '<button id="tgl" type="button" aria-expanded="yes">Filters</button>',
};

/** Return a runnable Studio snippet for exhibits that reproduce in Studio, or null for JS-only exhibits. */
export function studioSpecimenFor(exhibit: BugExhibit): string | null {
  if (exhibit.category === "static") return exhibit.diffBefore;
  return STUDIO_RUNTIME_SPECIMENS[exhibit.id] ?? null;
}
