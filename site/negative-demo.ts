export function buildBrokenDemoHtml(): string {
  return `<!doctype html>
<html lang="en">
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
      background: #f4f1e9;
      color: #172720;
      -webkit-font-smoothing: antialiased;
    }
    .card {
      background: #fffcf5;
      border: 1px solid #c9c3b6;
      border-radius: 14px;
      padding: 20px;
      max-width: 460px;
      box-shadow: 0 2px 12px rgba(16, 24, 21, 0.06);
    }
    .bar {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-bottom: 12px;
      font-size: 0.75rem;
      font-weight: 600;
      color: #424d45;
      letter-spacing: 0.04em;
      text-transform: uppercase;
    }
    .dot { width: 8px; height: 8px; border-radius: 999px; background: #185138; display: inline-block; }
    h1 { margin: 0 0 8px; font-size: 1rem; font-weight: 700; }
    p { margin: 0 0 16px; font-size: 0.875rem; line-height: 1.55; color: #424d45; }
    .trigger {
      min-height: 44px;
      padding: 10px 18px;
      border-radius: 8px;
      border: 1px solid #185044;
      background: #185044;
      color: #ffffff;
      font-weight: 600;
      font-size: 0.9rem;
      cursor: pointer;
      box-shadow: 0 2px 8px rgba(24, 80, 68, 0.2);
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
    <div class="bar"><span class="dot" aria-hidden="true"></span><span>Screenshot: OK</span></div>
    <h1>Static screenshot looks clean.</h1>
    <p>Click the button to open the settings modal — watch viewport clipping, contrast, and Tab focus break at once.</p>
    <button type="button" class="trigger" id="open-demo" aria-haspopup="dialog" aria-expanded="false" aria-controls="broken-dlg">
      Open Settings Modal
    </button>
    <div id="broken-dlg" role="dialog" aria-modal="true" aria-label="Settings" class="broken-dialog" hidden>
      <div><strong>Workspace settings</strong></div>
      <div>This opened dialog overflows narrow viewports, fails WCAG contrast, and lets Tab escape.</div>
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
