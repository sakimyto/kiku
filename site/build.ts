import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { auditContractMatrix, emitContractCss, generateAuditReportHtml, parseContractBoundary } from "../src/index.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import { KIKU_PACKAGE_NAME, KIKU_VERSION } from "../src/version.ts";
import { AREAS, countArea } from "../scripts/audit/invariants-summary.ts";
import type { KikuOracleReport, MultiRouteVerifyReport } from "../src/types.ts";

const SITE_DIR = resolve(import.meta.dir);
const ROOT_DIR = resolve(SITE_DIR, "..");
const DIST_DIR = join(SITE_DIR, "dist");
const ORIGIN = "https://kiku.sakimyto.com";
const LAB_URL = "https://sakimyto.com/lab/kiku";
const REPO_URL = "https://github.com/sakimyto/kiku";

const USED_UTILITIES = [
  "bg-surface-canvas",
  "bg-surface-card",
  "bg-surface-muted",
  "bg-surface-accent",
  "bg-surface-danger",
  "bg-surface-ok",
  "text-ink-primary",
  "text-ink-secondary",
  "text-ink-on-accent",
  "text-ink-on-danger",
  "text-ink-on-ok",
  "border",
  "border-border-default",
  "border-border-subtle",
  "rounded-lg",
  "rounded-md",
  "rounded-sm",
  "p-4",
  "p-3",
  "p-2",
  "px-4",
  "py-3",
  "py-2",
  "mt-4",
  "mb-2",
  "flex",
  "flex-col",
  "flex-wrap",
  "grid",
  "grid-cols-1",
  "gap-4",
  "gap-2",
  "items-center",
  "justify-between",
  "w-full",
  "mx-auto",
  "text-2xl",
  "text-base",
  "text-sm",
  "font-bold",
  "font-semibold",
  "layer-sticky",
  "layer-modal",
  "motion-snap",
];

function esc(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function writeOut(relPath: string, content: string): void {
  const full = join(DIST_DIR, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
}

function buildSiteStylesheet(): string {
  return `/* Structural & editorial layout rules for kiku.sakimyto.com (zero Tailwind CSS) */
*, *::before, *::after { box-sizing: border-box; }
html { color-scheme: light dark; scroll-padding-top: 84px; }
body {
  margin: 0;
  font-family: -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Noto Sans JP", "Segoe UI", system-ui, sans-serif;
  line-height: 1.65;
  -webkit-font-smoothing: antialiased;
}
p { max-width: 520px; }
.container { max-width: 1040px; margin: 0 auto; padding: 0 16px; }
.site-header {
  position: sticky;
  top: 0;
  z-index: 20;
  border-bottom: 1px solid var(--kiku-border-default);
}
.header-inner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 16px;
  max-width: 1040px;
  margin: 0 auto;
}
.brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  min-width: 44px;
  padding: 0 6px;
  border-radius: 8px;
  text-decoration: none;
  font-weight: 700;
  font-size: 1.05rem;
  letter-spacing: -0.02em;
}
.nav { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
.nav-link, .tap-link, .btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  min-width: 44px;
  padding: 8px 12px;
  border-radius: 8px;
  text-decoration: none;
  font-size: 0.9rem;
  font-weight: 600;
  cursor: pointer;
}
.nav-link:hover, .tap-link:hover { text-decoration: underline; }
.nav-link[aria-current="page"] {
  background: var(--kiku-surface-muted);
  text-decoration: underline;
  text-underline-offset: 4px;
}
.btn {
  border: 1px solid var(--kiku-border-default);
  background: var(--kiku-surface-card);
  color: var(--kiku-ink-primary);
}
.btn-primary {
  border-color: var(--kiku-surface-accent);
  background: var(--kiku-surface-accent);
  color: var(--kiku-ink-on-accent);
}
.brand:focus-visible, .btn:focus-visible, .nav-link:focus-visible, .tap-link:focus-visible, summary:focus-visible,
.brand:focus, .btn:focus, .nav-link:focus, .tap-link:focus, summary:focus {
  outline: 2px solid var(--kiku-surface-accent);
  outline-offset: 2px;
}
main { padding: 28px 0 48px; }
.stack { display: flex; flex-direction: column; gap: 24px; }
.stack-sm { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.hero-title {
  margin: 0;
  font-size: clamp(1.6rem, 3.6vw, 2.45rem);
  line-height: 1.2;
  letter-spacing: -0.025em;
}
.lead { margin: 0; font-size: 1.02rem; max-width: 560px; }
.split {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}
@media (min-width: 820px) {
  .split { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
}
.grid-3 {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
}
@media (min-width: 720px) {
  .grid-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
.panel {
  border: 1px solid var(--kiku-border-default);
  border-radius: 10px;
  padding: 16px;
  min-width: 0;
  max-width: 100%;
}
.badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 0.78rem;
  font-weight: 700;
  letter-spacing: 0.01em;
}
.demo-frame {
  width: 100%;
  max-width: 100%;
  height: 290px;
  border: 1px solid var(--kiku-border-default);
  border-radius: 8px;
  background: #ffffff;
}
pre {
  margin: 0;
  padding: 14px;
  max-width: 100%;
  border-radius: 8px;
  border: 1px solid var(--kiku-border-subtle);
  overflow-x: auto;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.82rem;
  line-height: 1.5;
}
code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.88em;
}
.table-wrap { width: 100%; max-width: 100%; overflow-x: auto; }
table { width: 100%; border-collapse: collapse; font-size: 0.9rem; }
th, td {
  text-align: left;
  padding: 10px 12px;
  border-bottom: 1px solid var(--kiku-border-subtle);
  vertical-align: top;
}
th { font-weight: 700; }
details {
  border: 1px solid var(--kiku-border-default);
  border-radius: 8px;
  padding: 4px 14px;
}
summary {
  cursor: pointer;
  min-height: 44px;
  display: flex;
  align-items: center;
  font-weight: 600;
}
details[open] { padding-bottom: 12px; }
dialog {
  max-width: min(520px, calc(100vw - 32px));
  max-height: calc(100vh - 32px);
  overflow: auto;
  border: 1px solid var(--kiku-border-default);
  border-radius: 12px;
  padding: 20px;
  background: var(--kiku-surface-card);
  color: var(--kiku-ink-primary);
}
dialog::backdrop { background: rgba(11, 15, 23, 0.6); }
.metric-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 12px;
}
.metric-value { font-size: 1.65rem; font-weight: 800; line-height: 1.15; letter-spacing: -0.02em; }
.metric-label { font-size: 0.82rem; }
.site-footer {
  border-top: 1px solid var(--kiku-border-default);
  padding: 20px 0 36px;
  font-size: 0.86rem;
}
.footer-links { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
@media (prefers-reduced-motion: reduce) {
  html { scroll-behavior: auto; }
}
`;
}

function buildBrokenDemoHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Broken Opened-State Demo — kiku</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 20px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
      background: #f8fafc;
      color: #0f172a;
    }
    .card {
      background: #ffffff;
      border: 1px solid #cbd5e1;
      border-radius: 10px;
      padding: 16px;
      max-width: 420px;
    }
    h1 { margin: 0 0 8px; font-size: 1rem; }
    p { margin: 0 0 14px; font-size: 0.875rem; color: #334155; }
    .trigger {
      min-height: 44px;
      padding: 10px 14px;
      border-radius: 8px;
      border: 1px solid #1e3a8a;
      background: #1e3a8a;
      color: #ffffff;
      font-weight: 600;
      cursor: pointer;
    }
    /* Intentionally broken opened modal: clips past viewport right edge, poor contrast, no focus trap */
    .broken-dialog {
      position: fixed;
      top: 40px;
      left: 260px;
      width: 320px;
      padding: 16px;
      border-radius: 8px;
      background: #e5e7eb;
      color: #9ca3af;
      border: 1px solid #d1d5db;
      box-shadow: 0 10px 25px rgba(0, 0, 0, 0.15);
    }
    .broken-dialog[hidden] { display: none; }
    .close-btn {
      margin-top: 10px;
      padding: 6px 10px;
      background: #f3f4f6;
      color: #9ca3af;
      border: 1px solid #d1d5db;
      border-radius: 6px;
      cursor: pointer;
    }
  </style>
</head>
<body>
  <main class="card">
    <h1>Static screenshot looks clean.</h1>
    <p>Click the button to open the settings dialog — then inspect what happens to viewport bounds, contrast, and focus.</p>
    <button type="button" class="trigger" id="open-demo" aria-haspopup="dialog" aria-expanded="false" aria-controls="broken-dlg">
      Open Settings Modal
    </button>
    <div id="broken-dlg" role="dialog" aria-modal="true" aria-label="Settings" class="broken-dialog" hidden>
      <div><strong>Workspace settings</strong></div>
      <div>This opened dialog overflows narrow viewports, fails WCAG contrast (2.1:1), and lets Tab escape.</div>
      <button type="button" id="close-demo" class="close-btn">Close</button>
    </div>
  </main>
  <script>
    const trigger = document.getElementById("open-demo");
    const dlg = document.getElementById("broken-dlg");
    const closeBtn = document.getElementById("close-demo");
    trigger.addEventListener("click", () => {
      const open = dlg.hasAttribute("hidden");
      if (open) {
        dlg.removeAttribute("hidden");
        trigger.setAttribute("aria-expanded", "true");
      } else {
        dlg.setAttribute("hidden", "");
        trigger.setAttribute("aria-expanded", "false");
      }
    });
    closeBtn.addEventListener("click", () => {
      dlg.setAttribute("hidden", "");
      trigger.setAttribute("aria-expanded", "false");
    });
  </script>
</body>
</html>`;
}

function layout(opts: {
  title: string;
  description: string;
  path: string;
  body: string;
  kikuCssBytes: number;
  jsonLd?: Record<string, unknown>;
}): string {
  const canonical = `${ORIGIN}${opts.path}`;
  const navItems = [
    { href: "/", label: "Overview" },
    { href: "/report/", label: "Live Report" },
    { href: "/case/sakimyto-com/", label: "sakimyto.com Case" },
    { href: "/invariants/", label: "Invariants" },
  ];
  const jsonLdScript = opts.jsonLd
    ? `\n  <script type="application/ld+json">${JSON.stringify(opts.jsonLd).replaceAll("<", "\\u003c")}</script>`
    : "";

  return `<!doctype html>
<html lang="ja">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${esc(opts.title)}</title>
  <meta name="description" content="${esc(opts.description)}" />
  <link rel="canonical" href="${esc(canonical)}" />
  <link rel="stylesheet" href="/kiku.css" />
  <link rel="stylesheet" href="/site.css" />${jsonLdScript}
</head>
<body class="bg-surface-canvas text-ink-primary">
  <header class="site-header bg-surface-card">
    <div class="header-inner">
      <a class="brand text-ink-primary" href="/">
        <span>kiku</span>
        <span class="badge bg-surface-muted text-ink-secondary">v${esc(KIKU_VERSION)}</span>
      </a>
      <nav class="nav" aria-label="Primary navigation">
        ${navItems
          .map(
            (item) =>
              `<a class="nav-link text-ink-primary" href="${item.href}"${item.href === opts.path ? ' aria-current="page"' : ""}>${esc(item.label)}</a>`,
          )
          .join("\n        ")}
        <button type="button" class="btn" id="theme-toggle" aria-pressed="false">Dark</button>
      </nav>
    </div>
  </header>

  <main>
    <div class="container stack">
      ${opts.body}
    </div>
  </main>

  <footer class="site-footer bg-surface-card text-ink-secondary">
    <div class="container stack-sm">
      <div class="footer-links">
        <a class="tap-link text-ink-primary" href="${LAB_URL}">sakimyto.com/lab/kiku</a>
        <a class="tap-link text-ink-primary" href="${REPO_URL}">GitHub</a>
        <a class="tap-link text-ink-primary" href="/report/">Self-Verify Report</a>
        <a class="tap-link text-ink-primary" href="/report/verify.json">verify.json</a>
      </div>
      <p style="margin:0;">
        Built without Tailwind CSS using experimental <code>kiku-native --tree-shake</code> (${opts.kikuCssBytes.toLocaleString("en-US")} B contract CSS) and verified every build by <code>kiku verify</code>.
      </p>
    </div>
  </footer>

  <script>
    (() => {
      const btn = document.getElementById("theme-toggle");
      if (!btn) return;
      const sync = () => {
        const isDark = document.documentElement.classList.contains("dark");
        btn.setAttribute("aria-pressed", String(isDark));
        btn.textContent = isDark ? "Light" : "Dark";
      };
      btn.addEventListener("click", () => {
        document.documentElement.classList.toggle("dark");
        sync();
      });
      sync();
    })();
  </script>
</body>
</html>`;
}

function renderHomeBody(demoReport: KikuOracleReport): string {
  const demoSummaryJson = JSON.stringify(
    {
      exitCode: 1,
      partial: demoReport.partial,
      durationMs: Math.round(demoReport.durationMs),
      summary: demoReport.summary,
      violations: demoReport.violations.map((v) => ({
        code: v.code,
        severity: v.severity,
        viewport: v.viewport,
        selector: v.target.selector,
        measured: v.measured,
        fix: v.fixHint.suggestedActions[0],
      })),
    },
    null,
    2,
  );

  const distinctCodes = [...new Set(demoReport.violations.map((v) => v.code))];

  return `
    <section class="stack-sm">
      <div>
        <span class="badge bg-surface-accent text-ink-on-accent">Zero-Test Live UI State Oracle</span>
      </div>
      <h1 class="hero-title">スクリーンショットは通る。開くと壊れている。<br />kiku はそこをテストなしで検査する。</h1>
      <p class="lead text-ink-secondary">
        <code>${esc(KIKU_PACKAGE_NAME)}</code> は、Tailwind CSS や AI が生成した UI の「開いた後の状態」を実 Chromium で自動探索し、見切れ・フォーカス抜け・コントラスト崩壊を終了コード <code>0 / 1 / 2 / 3</code> で返す検証ツールです。既存の Tailwind を捨てずにそのまま導入できます。
      </p>
      <div class="footer-links">
        <button type="button" class="btn btn-primary" id="open-quickstart" aria-haspopup="dialog" aria-controls="quickstart-dialog">2行で始める（CLI / MCP）</button>
        <a class="btn" href="/report/">このサイト自身の検証レポートを見る</a>
        <a class="btn" href="/case/sakimyto-com/">sakimyto.com 336ファイル実測事例</a>
      </div>
    </section>

    <section class="split" aria-label="Broken UI demo and real kiku verify output">
      <div class="panel bg-surface-card stack-sm">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <strong>1. 壊れた画面（実際にクリックして確認）</strong>
          <span class="badge bg-surface-muted text-ink-secondary">/demo-broken.html</span>
        </div>
        <iframe class="demo-frame" src="/demo-broken.html" title="Broken opened-state UI demo"></iframe>
        <p class="text-sm text-ink-secondary" style="margin:0;">
          初期表示は問題なく見えますが、「Open Settings Modal」を押すと幅 375px では右端から見切れ、文字コントラストが 2.1:1 に落ち、Tab キーが外へ抜けます。
        </p>
      </div>

      <div class="panel bg-surface-card stack-sm">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <strong>2. ビルド時に実走した <code>kiku verify</code> の生出力</strong>
          <span class="badge bg-surface-danger text-ink-on-danger">exit 1 · ${demoReport.summary.errorCount} errors</span>
        </div>
        <p class="text-sm text-ink-secondary" style="margin:0;">
          検出コード: ${distinctCodes.map((c) => `<code>${esc(c)}</code>`).join(" / ")}（所要 ${Math.round(demoReport.durationMs)}ms・モックなしの実測 JSON）
        </p>
        <pre class="bg-surface-muted text-ink-primary">${esc(demoSummaryJson)}</pre>
      </div>
    </section>

    <section class="grid-3" aria-label="Core capabilities">
      <article class="panel bg-surface-card stack-sm">
        <h2 style="margin:0;font-size:1.05rem;">1. テスト不要の状態探索（verify）</h2>
        <p class="text-sm text-ink-secondary" style="margin:0;">
          ダイアログ・メニュー・タブ・アコーディオンを自動クリックし、開いた状態の見切れ・重なり・フォーカストラップ・ダークモードコントラストを検査します。
        </p>
      </article>
      <article class="panel bg-surface-card stack-sm">
        <h2 style="margin:0;font-size:1.05rem;">2. 未完了を緑にしない終了コード</h2>
        <p class="text-sm text-ink-secondary" style="margin:0;">
          <code>0</code>=合格、<code>1</code>=違反あり、<code>2</code>=設定/入力エラー、<code>3</code>=予算超過による未完了。AI エージェントの自律修正ループで偽の合格を防ぎます。
        </p>
      </article>
      <article class="panel bg-surface-card stack-sm">
        <h2 style="margin:0;font-size:1.05rem;">3. Tailwind のまま導入（check / Vite）</h2>
        <p class="text-sm text-ink-secondary" style="margin:0;">
          契約ファイルなしの <code>kiku check</code> は実バグ（競合クラス・無効プロパティ等）だけを報告。契約を足すとトークン・コントラスト規約まで強制できます。
        </p>
      </article>
    </section>

    <section class="panel bg-surface-card stack-sm">
      <h2 style="margin:0;font-size:1.15rem;">kiku があえてやらないこと</h2>
      <div class="stack-sm">
        <details>
          <summary>既存の Tailwind CSS ユーティリティ全面置換は狙いません</summary>
          <p class="text-sm text-ink-secondary" style="margin:8px 0 0;">
            実サイト（sakimyto.com・336 TSX）で計測した結果、既存 Tailwind ユーティリティ 1,919 種に対する <code>kiku-native</code> の互換上限は 28.19% でした。既存アプリは <code>backend: "tailwind-v4"</code> の共存が正道であり、<code>kiku-native</code> はこの公式サイトのような新規静的サイト向けの実験機能と位置づけています。
          </p>
        </details>
        <details>
          <summary>安全性の証明が済むまで自動書き換え（--fix / lift --write）は公開しません</summary>
          <p class="text-sm text-ink-secondary" style="margin:8px 0 0;">
            不変条件監査で構文破損や <code>"use client"</code> 移動の反例が残っているため、v${esc(KIKU_VERSION)} では CLI からのファイル破壊的書き換えを明示的に無効化（exit 2）しています。
          </p>
        </details>
        <details>
          <summary>公開エントリは 4 つ（. / ./ui / ./vite / ./oracle）に絞っています</summary>
          <p class="text-sm text-ink-secondary" style="margin:8px 0 0;">
            未成熟なヘッドレス部品群や周辺バンドラは初回公開面から外し、検査オラクル・契約・静的チェック・MCP 連携の信頼性に集中しています。
          </p>
        </details>
      </div>
    </section>

    <dialog id="quickstart-dialog" aria-labelledby="qs-title">
      <div class="stack-sm">
        <h2 id="qs-title" style="margin:0;font-size:1.15rem;">Quickstart（CLI / MCP）</h2>
        <pre class="bg-surface-muted text-ink-primary"># 1. 実ページの開いた状態をゼロテスト検査（リモートURLは --budget 指定）
npx ${esc(KIKU_PACKAGE_NAME)} verify http://localhost:3000 --budget 5000

# 2. 既存 Tailwind / TSX の実バグだけを静的検査（契約なし既定）
npx ${esc(KIKU_PACKAGE_NAME)} check src

# 3. AI エージェント向け MCP stdio サーバー起動
npx ${esc(KIKU_PACKAGE_NAME)} mcp</pre>
        <div style="display:flex;justify-content:flex-end;">
          <button type="button" class="btn btn-primary" id="close-quickstart">閉じる</button>
        </div>
      </div>
    </dialog>

    <script>
      (() => {
        const dlg = document.getElementById("quickstart-dialog");
        const openBtn = document.getElementById("open-quickstart");
        const closeBtn = document.getElementById("close-quickstart");
        if (!dlg || !openBtn || !closeBtn) return;
        openBtn.addEventListener("click", () => {
          dlg.showModal();
          closeBtn.focus();
        });
        closeBtn.addEventListener("click", () => {
          dlg.close();
          openBtn.focus();
        });
        dlg.addEventListener("keydown", (e) => {
          if (e.key === "Tab") {
            e.preventDefault();
            closeBtn.focus();
          }
        });
        dlg.addEventListener("close", () => {
          openBtn.focus();
        });
      })();
    </script>
  `;
}

function renderCaseStudyBody(): string {
  return `
    <section class="stack-sm">
      <div><span class="badge bg-surface-muted text-ink-secondary">Real-World Dogfood Case Study</span></div>
      <h1 class="hero-title">sakimyto.com（336 TSX）への実測監査と設計転換</h1>
      <p class="lead text-ink-secondary">
        合成フィクスチャではなく、本番運用中の Vite 7 + Tailwind CSS 4.3 + React 19 + TanStack Start + Cloudflare Workers サイト（336 TSX / 89,500 行）に kiku をそのまま当てて得られた一次データです。
      </p>
    </section>

    <section class="metric-row">
      <div class="panel bg-surface-card">
        <div class="metric-value">351 ms</div>
        <div class="metric-label text-ink-secondary">336 TSX の静的走査時間</div>
      </div>
      <div class="panel bg-surface-card">
        <div class="metric-value">1,010 → 4</div>
        <div class="metric-label text-ink-secondary">契約なし既定の見直しによる指摘ノイズ削減</div>
      </div>
      <div class="panel bg-surface-card">
        <div class="metric-value">3 件</div>
        <div class="metric-label text-ink-secondary">本番 Header.tsx で実検出したライトモード競合</div>
      </div>
      <div class="panel bg-surface-card">
        <div class="metric-value">28.19%</div>
        <div class="metric-label text-ink-secondary">既存 Tailwind に対する kiku-native 互換上限</div>
      </div>
    </section>

    <section class="panel bg-surface-card stack-sm">
      <h2 style="margin:0;font-size:1.15rem;">1. 静的検査（kiku check）で見えた現実と改善</h2>
      <p class="text-sm text-ink-secondary" style="margin:0;">
        初期版で契約なしの <code>kiku check src</code> を実行したところ、336 ファイルから 1,010 件のエラーが出て、うち 979 件（96.9%）が <code>MISSING_INTERACTION_STATE</code> という方針ノイズでした。一方、その中に本物のバグ（<code>Header.tsx</code> 178・203・290 行の <code>light:text-gray-600</code> / <code>light:text-gray-900</code> 競合によるライトモード hover 欠落）が 3 件含まれていました。
      </p>
      <p class="text-sm text-ink-secondary" style="margin:0;">
        この実測を受け、v${esc(KIKU_VERSION)} では<strong>契約ファイルがない既定実行では方針系ルールを抑止し、実バグだけを出す</strong>設計へ変更。再実測で 1,010 件 → 4 件（<code>Header.tsx</code> 3 件＋<code>ClassicPrompt.tsx</code> のインライン <code>&lt;label&gt;</code> 余白 1 件）までノイズを削りました。同時に、約 540〜600KB の JSON 出力がパイプ経由で 64KB で切断される CLI バグも発見・修正しました。
      </p>
    </section>

    <section class="panel bg-surface-card stack-sm">
      <h2 style="margin:0;font-size:1.15rem;">2. ライブ検証（kiku verify）の本番実測</h2>
      <p class="text-sm text-ink-secondary" style="margin:0;">
        本番 <code>https://sakimyto.com</code> の 3 ルート（<code>/</code>・<code>/blog</code>・<code>/lab</code>）を <code>375x812</code> と <code>1280x800</code> で実走した結果：
      </p>
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>Route</th><th>Duration</th><th>Widgets</th><th>Errors</th><th>Warnings</th><th>Partial</th></tr>
          </thead>
          <tbody>
            <tr><td><code>/</code></td><td>2,333 ms</td><td>1</td><td>0</td><td>5 (<code>TAP_TARGET_TOO_SMALL</code>)</td><td><code>false</code></td></tr>
            <tr><td><code>/blog</code></td><td>2,139 ms</td><td>3</td><td>0</td><td>5 (<code>TAP_TARGET_TOO_SMALL</code>)</td><td><code>false</code></td></tr>
            <tr><td><code>/lab</code></td><td>930 ms</td><td>3</td><td>0</td><td>5 (<code>TAP_TARGET_TOO_SMALL</code>)</td><td><code>false</code></td></tr>
          </tbody>
        </table>
      </div>
      <p class="text-sm text-ink-secondary" style="margin:0;">
        初回実走でリモート HTTPS 応答が既定 2,000ms 予算を超え <code>exit 3</code> になったことから、CLI に <code>--budget &lt;ms&gt;</code> オプションと複数ルート JSON の <code>summary.partial</code> を追加し、<code>--budget 5000</code> で <code>exit 0 / partial: false</code> を確認しました。
      </p>
    </section>

    <section class="panel bg-surface-card stack-sm">
      <h2 style="margin:0;font-size:1.15rem;">3. Tailwind v4 共存 vs ゼロ Tailwind 化の判定</h2>
      <p class="text-sm text-ink-secondary" style="margin:0;">
        Tailwind 4.3.0 Oxide Scanner で抽出した 1,919 種の生成ユーティリティに対し、<code>kiku-native</code> が表示互換を保てる上限は 541 種（28.19%）。逆に <code>backend: "tailwind-v4"</code>＋<code>@sakimyto/kiku/vite</code> の隔離共存ビルドは Vite 7 + Cloudflare + TanStack Start で client（1,255 modules）/ SSR（1,320 modules）とも成功し、既存の <code>app.css</code> 出力ハッシュを 1 バイトも変えませんでした（さらに <code>scope</code> 指定時の <code>:root</code> 出力漏れも修正済み）。
      </p>
    </section>
  `;
}

function renderInvariantsBody(): string {
  const counts = AREAS.map((area) =>
    countArea(area, readFileSync(join(ROOT_DIR, "docs", "invariants", `${area}.md`), "utf8")),
  );
  const totalInvariants = counts.reduce((s, r) => s + r.rows, 0);
  const totalDeductive = counts.reduce((s, r) => s + r.proved, 0);
  const totalTested = counts.reduce((s, r) => s + r.tested, 0);
  const totalCounter = counts.reduce((s, r) => s + r.counterexample, 0);

  return `
    <section class="stack-sm">
      <div><span class="badge bg-surface-muted text-ink-secondary">Transparent Formal Audit</span></div>
      <h1 class="hero-title">不変条件と既知反例の公開台帳</h1>
      <p class="lead text-ink-secondary">
        kiku は「証明できた性質」「サンプルテスト済みの性質」「まだ破れる反例」を区別してリポジトリ内でテスト管理しています。この表はビルド時に <code>docs/invariants/*.md</code> から自動集計しています。
      </p>
    </section>

    <section class="panel bg-surface-card stack-sm">
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Area</th>
              <th>Total</th>
              <th>Deductive / Exhaustive</th>
              <th>Tested (Property)</th>
              <th>Known Counterexamples</th>
            </tr>
          </thead>
          <tbody>
            ${counts
              .map(
                (row) =>
                  `<tr><td><strong>${esc(row.area)}</strong></td><td>${row.rows}</td><td>${row.proved}</td><td>${row.tested}</td><td>${row.counterexample}</td></tr>`,
              )
              .join("\n            ")}
            <tr>
              <td><strong>All</strong></td>
              <td><strong>${totalInvariants}</strong></td>
              <td><strong>${totalDeductive}</strong></td>
              <td><strong>${totalTested}</strong></td>
              <td><strong>${totalCounter}</strong></td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="text-sm text-ink-secondary" style="margin:0;">
        v${esc(KIKU_VERSION)} では公開面を 4 exports に絞ったうえで、実戦ブロッカー 11 件（<code>MCP-SERVE</code>・<code>X10</code>・<code>X10b</code>・<code>X9c</code>・<code>WALK-DANGLING</code>・<code>WALK-CYCLE</code>・<code>REPORT-XSS-STYLE</code>・<code>PLAYGROUND-XSS-STYLE</code>・<code>INV-PROBE-SELECTOR-ROUNDTRIP</code>・<code>INV-PROBE-WID-UNIQUE</code>・<code>INV-ORACLE-ROUTE-ISOLATION</code>）を修正して反例から合格テストへ昇格しました（92 → ${totalCounter} 件）。残る反例の大半は初回公開から外した部品群・自動書き換え系です。
      </p>
    </section>
  `;
}

function renderSelfReportBody(multi: MultiRouteVerifyReport, rawReportHtmlPath: string): string {
  const statusBadge =
    multi.summary.passed && !multi.partial && multi.summary.totalErrors === 0 && multi.summary.totalWarnings === 0
      ? `<span class="badge bg-surface-ok text-ink-on-ok">PASS · exit 0 · partial: false</span>`
      : `<span class="badge bg-surface-danger text-ink-on-danger">ATTENTION · errors ${multi.summary.totalErrors}</span>`;

  return `
    <section class="stack-sm">
      <div>${statusBadge}</div>
      <h1 class="hero-title">kiku.sakimyto.com 自己検証レポート</h1>
      <p class="lead text-ink-secondary">
        このサイト自身をビルド直後にローカル HTTP 配信し、<code>kiku verify</code>（Chromium 実ブラウザ・<code>375x812</code> &amp; <code>1280x800</code>・ライト＋ダーク再走査）で検査した実測結果です。
      </p>
    </section>

    <section class="metric-row">
      <div class="panel bg-surface-card">
        <div class="metric-value">${multi.summary.routesChecked}</div>
        <div class="metric-label text-ink-secondary">Verified routes</div>
      </div>
      <div class="panel bg-surface-card">
        <div class="metric-value">${multi.summary.totalErrors}</div>
        <div class="metric-label text-ink-secondary">Errors</div>
      </div>
      <div class="panel bg-surface-card">
        <div class="metric-value">${multi.summary.totalWarnings}</div>
        <div class="metric-label text-ink-secondary">Warnings</div>
      </div>
      <div class="panel bg-surface-card">
        <div class="metric-value">${Math.round(multi.durationMs)} ms</div>
        <div class="metric-label text-ink-secondary">Total Chromium duration</div>
      </div>
    </section>

    <section class="panel bg-surface-card stack-sm">
      <h2 style="margin:0;font-size:1.15rem;">ルート別実測</h2>
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>Route</th><th>Partial</th><th>Widgets</th><th>Errors</th><th>Warnings</th><th>Duration</th></tr>
          </thead>
          <tbody>
            ${multi.routes
              .map(
                (entry) =>
                  `<tr><td><code>${esc(entry.route)}</code></td><td><code>${String(entry.report.partial)}</code></td><td>${entry.report.summary.widgetsDiscovered}</td><td>${entry.report.summary.errorCount}</td><td>${entry.report.summary.warningCount}</td><td>${Math.round(entry.report.durationMs)} ms</td></tr>`,
              )
              .join("\n            ")}
          </tbody>
        </table>
      </div>
      <div class="footer-links">
        <a class="btn" href="/report/verify.json">生 JSON を開く（/report/verify.json）</a>
        <a class="btn" href="${esc(rawReportHtmlPath)}">kiku 生成スタンドアロン HTML レポート</a>
      </div>
    </section>
  `;
}

export interface SiteBuildResult {
  readonly distDir: string;
  readonly kikuCssBytes: number;
  readonly demoReport: KikuOracleReport;
  readonly siteReport: MultiRouteVerifyReport;
  readonly reportPageVerification: KikuOracleReport;
}

export async function buildAndVerifySite(): Promise<SiteBuildResult> {
  rmSync(DIST_DIR, { recursive: true, force: true });
  mkdirSync(DIST_DIR, { recursive: true });

  const contract = await parseContractBoundary({
    contractPath: join(SITE_DIR, "kiku.contract.ts"),
  });
  const matrixAudit = auditContractMatrix(contract);
  if (matrixAudit.failingRoles.length > 0) {
    throw new Error(`Site contract contrast audit failed: ${JSON.stringify(matrixAudit.failingRoles)}`);
  }

  const emitted = emitContractCss(contract, {
    backend: "kiku-native",
    treeShake: true,
    usedUtilities: USED_UTILITIES,
  });

  writeOut("kiku.css", emitted.css);
  writeOut("site.css", buildSiteStylesheet());
  writeOut("demo-broken.html", buildBrokenDemoHtml());

  const serveDist = () =>
    Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        let pathname = decodeURIComponent(url.pathname);
        if (pathname.endsWith("/")) pathname += "index.html";
        const candidate = resolve(DIST_DIR, pathname.replace(/^\/+/, ""));
        if (!candidate.startsWith(DIST_DIR)) {
          return new Response("Forbidden", { status: 403 });
        }
        try {
          const content = readFileSync(candidate);
          const ext = candidate.slice(candidate.lastIndexOf("."));
          const contentType =
            ext === ".html"
              ? "text/html; charset=utf-8"
              : ext === ".css"
                ? "text/css; charset=utf-8"
                : ext === ".json"
                  ? "application/json; charset=utf-8"
                  : "application/octet-stream";
          return new Response(content, { headers: { "content-type": contentType } });
        } catch {
          return new Response("Not Found", { status: 404 });
        }
      },
    });

  const server = serveDist();
  const baseUrl = `http://127.0.0.1:${server.port}`;
  const engine = new KikuOracleEngine();

  try {
    await engine.ensureBrowser();

    // 1. Capture REAL violations on /demo-broken.html to embed in the hero
    const demoReport = await engine.verify({
      url: `${baseUrl}/demo-broken.html`,
      viewports: ["375x812", "1280x800"],
      contract,
      timeoutBudgetMs: 5000,
    });
    if (demoReport.summary.errorCount === 0) {
      throw new Error("Expected /demo-broken.html to produce real oracle errors, got 0");
    }

    // 2. Write main pages using the real captured demo output
    const topJsonLd = {
      "@context": "https://schema.org",
      "@type": "SoftwareApplication",
      name: "kiku",
      applicationCategory: "DeveloperApplication",
      operatingSystem: "Cross-platform",
      url: `${ORIGIN}/`,
      softwareVersion: KIKU_VERSION,
      codeRepository: REPO_URL,
      creator: { "@id": "https://sakimyto.com/#person" },
      isPartOf: LAB_URL,
      sameAs: [LAB_URL, REPO_URL],
    };

    writeOut(
      "index.html",
      layout({
        title: "kiku — Zero-Test Live UI State Oracle & Design-Contract Checker",
        description:
          "スクリーンショットは通るが開くと壊れるUIを、テストなしで検査するライブ状態オラクル＆契約チェッカー。",
        path: "/",
        body: renderHomeBody(demoReport),
        kikuCssBytes: emitted.bytes,
        jsonLd: topJsonLd,
      }),
    );

    writeOut(
      "case/sakimyto-com/index.html",
      layout({
        title: "sakimyto.com Case Study — kiku",
        description: "336 TSX の本番サイト sakimyto.com に kiku check / verify を当てた一次実測データ。",
        path: "/case/sakimyto-com/",
        body: renderCaseStudyBody(),
        kikuCssBytes: emitted.bytes,
      }),
    );

    writeOut(
      "invariants/index.html",
      layout({
        title: "Invariants & Counterexamples — kiku",
        description: "kiku の不変条件・証明・テスト・既知反例の公開集計。",
        path: "/invariants/",
        body: renderInvariantsBody(),
        kikuCssBytes: emitted.bytes,
      }),
    );

    writeOut(
      "404.html",
      layout({
        title: "Not Found — kiku",
        description: "Page not found on kiku.sakimyto.com.",
        path: "/404.html",
        body: `<section class="panel bg-surface-card stack-sm"><h1 class="hero-title">404 Not Found</h1><p class="text-ink-secondary">指定されたページは見つかりませんでした。</p><div><a class="btn btn-primary" href="/">トップへ戻る</a></div></section>`,
        kikuCssBytes: emitted.bytes,
      }),
    );

    // 3. Run REAL kiku verify across the generated public pages
    const siteReport = await engine.verifyRoutes(baseUrl, ["/", "/case/sakimyto-com/", "/invariants/"], {
      viewports: ["375x812", "1280x800"],
      contract,
      timeoutBudgetMs: 5000,
    });

    const primaryReport = siteReport.routes[0]?.report;
    if (!primaryReport) {
      throw new Error("Missing primary route report");
    }

    const publicSiteReport: MultiRouteVerifyReport = {
      ...siteReport,
      baseUrl: ORIGIN,
      routes: siteReport.routes.map((entry) => ({
        ...entry,
        url: entry.url.replace(baseUrl, ORIGIN),
        report: {
          ...entry.report,
          url: entry.report.url.replace(baseUrl, ORIGIN),
        },
      })),
    };

    const auditHtml = generateAuditReportHtml({
      title: "kiku.sakimyto.com Self-Audit Report",
      contract,
      multiRouteReport: publicSiteReport,
    }).html;
    writeOut("report/audit.html", auditHtml);
    writeOut(
      "report/verify.json",
      JSON.stringify(
        {
          generatedFor: ORIGIN,
          kikuVersion: KIKU_VERSION,
          kikuCssBytes: emitted.bytes,
          ...publicSiteReport,
        },
        null,
        2,
      ),
    );
    writeOut(
      "report/index.html",
      layout({
        title: "Self-Verify Report — kiku",
        description: "kiku.sakimyto.com 自身の最新 kiku verify 検証レポート。",
        path: "/report/",
        body: renderSelfReportBody(siteReport, "/report/audit.html"),
        kikuCssBytes: emitted.bytes,
      }),
    );

    // 4. Verify /report/ itself as well
    const reportPageVerification = await engine.verify({
      url: `${baseUrl}/report/`,
      viewports: ["375x812", "1280x800"],
      contract,
      timeoutBudgetMs: 5000,
    });

    const failures: string[] = [];
    if (siteReport.partial) failures.push("siteReport.partial is true");
    if (!siteReport.summary.passed || siteReport.summary.totalErrors > 0 || siteReport.summary.totalWarnings > 0) {
      failures.push(
        `siteReport violations: ${JSON.stringify(
          siteReport.routes.flatMap((r) => r.report.violations.map((v) => ({ route: r.route, code: v.code, severity: v.severity, viewport: v.viewport, selector: v.target.selector, measured: v.measured }))),
        )}`,
      );
    }
    if (reportPageVerification.partial || !reportPageVerification.summary.passed || reportPageVerification.summary.errorCount > 0 || reportPageVerification.summary.warningCount > 0) {
      failures.push(
        `/report/ violations: ${JSON.stringify(
          reportPageVerification.violations.map((v) => ({ code: v.code, severity: v.severity, viewport: v.viewport, selector: v.target.selector, measured: v.measured })),
        )}`,
      );
    }
    if (primaryReport.summary.widgetsDiscovered < 3) {
      failures.push(`Expected >= 3 interactive widgets discovered on /, got ${primaryReport.summary.widgetsDiscovered}`);
    }
    if (failures.length > 0) {
      throw new Error(`kiku.sakimyto.com self-verification failed:\n${failures.join("\n")}`);
    }

    return {
      distDir: DIST_DIR,
      kikuCssBytes: emitted.bytes,
      demoReport,
      siteReport,
      reportPageVerification,
    };
  } finally {
    await engine.close();
    server.stop(true);
  }
}

if (import.meta.main) {
  const result = await buildAndVerifySite();
  console.log(
    JSON.stringify(
      {
        status: "ok",
        kikuCssBytes: result.kikuCssBytes,
        demoErrorsCaught: result.demoReport.summary.errorCount,
        demoCodes: [...new Set(result.demoReport.violations.map((v) => v.code))],
        siteRoutesVerified: result.siteReport.summary.routesChecked + 1,
        siteErrors: result.siteReport.summary.totalErrors + result.reportPageVerification.summary.errorCount,
        siteWarnings: result.siteReport.summary.totalWarnings + result.reportPageVerification.summary.warningCount,
        sitePartial: result.siteReport.partial || result.reportPageVerification.partial,
      },
      null,
      2,
    ),
  );
}
