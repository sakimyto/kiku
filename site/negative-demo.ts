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
