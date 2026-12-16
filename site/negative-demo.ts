// Emitted inline in buildBrokenDemoHtml(); build.ts adds its sha256 to script-src.
export const brokenDemoScript = `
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
  `;

export function buildBrokenDemoHtml(auditorUrl?: string, lang: "en" | "ja" = "en"): string {
  const t = (en: string, ja: string) => lang === "ja" ? ja : en;
  return `<!doctype html>
<html lang="${lang}">
<head>
  <meta charset="utf-8" />
  <meta name="robots" content="noindex, nofollow" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Broken Opened-State Demo — kiku</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 18px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Hiragino Sans", system-ui, sans-serif;
      background: #f6faf7;
      color: #171d1b;
      -webkit-font-smoothing: antialiased;
    }
    .card {
      background: #ffffff;
      border: 1px solid #bfc9c4;
      border-radius: 20px;
      padding: 20px;
      max-width: 460px;
      box-shadow: 0 2px 12px rgba(15, 21, 19, 0.06);
    }
    .bar {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-bottom: 12px;
      font-size: 0.75rem;
      font-weight: 600;
      color: #3f4945;
      letter-spacing: 0.04em;
      text-transform: uppercase;
    }
    .dot { width: 8px; height: 8px; border-radius: 999px; background: #0f5a3e; display: inline-block; }
    h1 { margin: 0 0 8px; font-size: 1rem; font-weight: 700; }
    p { margin: 0 0 16px; font-size: 0.875rem; line-height: 1.55; color: #3f4945; }
    .trigger {
      min-height: 44px;
      padding: 10px 20px;
      border-radius: 999px;
      border: 1px solid #006a56;
      background: #006a56;
      color: #ffffff;
      font-weight: 600;
      font-size: 0.9rem;
      cursor: pointer;
      box-shadow: 0 2px 8px rgba(0, 106, 86, 0.2);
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
    ${auditorUrl ? `
    :root { --kiku-live-hud-top: auto; --kiku-live-hud-bottom: 12px; --kiku-live-hud-height: min(360px, calc(100vh - 24px)); --kiku-live-findings-height: 112px; }
    .broken-dialog { left: min(260px, 40vw); }` : ""}
  </style>
</head>
<body>
  <main class="card">
    <div class="bar"><span class="dot" aria-hidden="true"></span><span>${t("Screenshot: OK", "スクリーンショットは正常")}</span></div>
    <h1>${t("Static screenshot looks clean.", "止まった画面では崩れて見えません。")}</h1>
    <p>${auditorUrl
      ? t("The settings modal is open. The auditor marks what broke.", "設定モーダルを開いた状態です。実測で崩れた箇所に印が付きます。")
      : "Click the button to open the settings modal — watch viewport clipping, contrast, and Tab focus break at once."}</p>
    <button type="button" class="trigger" id="open-demo" aria-haspopup="dialog" aria-expanded="${Boolean(auditorUrl)}" aria-controls="broken-dlg">
      ${t("Open Settings Modal", "設定を開く")}
    </button>
    <div id="broken-dlg" role="dialog" aria-modal="true" aria-label="${t("Settings", "設定")}" class="broken-dialog"${auditorUrl ? "" : " hidden"}>
      <div><strong>${t("Workspace settings", "ワークスペース設定")}</strong></div>
      <div>${t("This opened dialog overflows narrow viewports, fails WCAG contrast, and lets Tab escape.", "狭い画面ではみ出し、文字が読みにくく、Tab のフォーカスが外へ移ります。")}</div>
      <button type="button" id="close-demo" class="close-btn">${t("Close", "閉じる")}</button>
    </div>
  </main>
  <script>${brokenDemoScript}</script>
  ${auditorUrl ? `<script src="${auditorUrl}"></script>` : ""}
</body>
</html>`;
}
