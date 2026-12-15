import { escapeStyleText } from "./html-style.ts";
import { contrastRatio } from "./color.ts";
import { emitContractCss } from "./compiler.ts";
import {
  accordionAttrs,
  dialogAttrs,
  fieldAttrs,
  KIKU_PRIMITIVES_RUNTIME_SCRIPT,
  menuAttrs,
  popoverAttrs,
  tabsAttrs,
  toHtmlAttrs,
} from "./primitives.ts";
import type { CompiledContract } from "./types.ts";

function renderAttrs(attrs: Record<string, unknown>): string {
  return Object.entries(toHtmlAttrs(attrs))
    .filter(([, v]) => v !== undefined && v !== false)
    .map(([k, v]) => (v === true ? k : `${k}="${escapeHtml(String(v))}"`))
    .join(" ");
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

export interface PlaygroundResult {
  readonly html: string;
  readonly cssBytes: number;
  readonly matrixRows: number;
  readonly themes: readonly string[];
}

/** Generate a standalone zero-server HTML design-system playground that passes kiku verify cleanly. */
export function generatePlaygroundHtml(
  contract: CompiledContract,
  options: { readonly title?: string } = {}
): PlaygroundResult {
  const dlg = dialogAttrs({ id: "pg-dlg", closeLabel: "Close dialog" });
  const pop = popoverAttrs({ id: "pg-pop" });
  const tabs = tabsAttrs({ id: "pg-tabs" });
  const menu = menuAttrs({ id: "pg-menu" });
  const acc = accordionAttrs({ id: "pg-acc" });
  const field = fieldAttrs({ id: "pg-input" });

  const utilities = [
    "bg-surface-canvas",
    "bg-surface-card",
    "text-ink-primary",
    "text-ink-secondary",
    "border",
    "border-border-default",
    "rounded-lg",
    "rounded-md",
    "rounded-sm",
    "p-6",
    "p-4",
    "p-3",
    "p-2",
    "px-4",
    "px-3",
    "py-3",
    "py-2",
    "mt-4",
    "mb-2",
    "flex",
    "flex-col",
    "flex-wrap",
    "grid",
    "grid-cols-1",
    "@container",
    "@md:grid-cols-2",
    "gap-4",
    "gap-2",
    "items-center",
    "justify-between",
    "sticky",
    "top-0",
    "fixed",
    "inset-0",
    "w-full",
    "max-w-screen-lg",
    "max-w-prose",
    "mx-auto",
    "overflow-x-auto",
    "text-2xl",
    "text-base",
    "text-sm",
    "font-bold",
    "font-semibold",
    "font-mono",
    "tabular-nums",
    "divide-y",
    "layer-sticky",
    "layer-popover",
    "layer-backdrop",
    "layer-modal",
    "motion-snap",
    "motion-overlay",
    "shadow-md",
    "sr-only",
  ];

  const emitted = emitContractCss(contract, {
    backend: "kiku-native",
    usedUtilities: utilities,
  });

  const themes = contract.visual.themes;
  const themeButtons = themes
    .map(
      (t) =>
        `<button type="button" data-kiku-theme="${escapeHtml(t)}" class="k-button bg-surface-canvas text-ink-primary border border-border-default rounded-md px-3 py-2 text-sm">Theme: ${escapeHtml(t)}</button>`
    )
    .join("\n        ");

  const matrixRowsHtml: string[] = [];
  for (const sKey of Object.keys(contract.visual.surfaces)) {
    for (const iKey of Object.keys(contract.visual.inks)) {
      const cells = themes
        .map((theme) => {
          const s = contract.visual.surfaces[sKey]?.[theme];
          const i = contract.visual.inks[iKey]?.[theme];
          if (!s || !i) return `<td class="px-3 py-2 text-sm">-</td>`;
          const ratio = contrastRatio(i.rgba, s.rgba);
          const grade = ratio >= 7 ? "AAA" : ratio >= 4.5 ? "AA" : ratio >= 3 ? "AA Large" : "FAIL";
          return `<td class="px-3 py-2 text-sm tabular-nums">${ratio.toFixed(2)}:1 (${grade})</td>`;
        })
        .join("");
      const lightS = contract.visual.surfaces[sKey]?.["light"]?.raw ?? "transparent";
      const lightI = contract.visual.inks[iKey]?.["light"]?.raw ?? "transparent";
      matrixRowsHtml.push(
        `<tr><td class="px-3 py-2 text-sm font-mono"><span aria-hidden="true" style="display:inline-block;width:12px;height:12px;border-radius:3px;border:1px solid var(--kiku-border-default);background:${escapeHtml(lightS)};vertical-align:middle;margin-right:6px;"></span>bg-surface-${escapeHtml(sKey)}</td><td class="px-3 py-2 text-sm font-mono"><span aria-hidden="true" style="display:inline-block;width:12px;height:12px;border-radius:3px;border:1px solid var(--kiku-border-default);background:${escapeHtml(lightI)};vertical-align:middle;margin-right:6px;"></span>text-ink-${escapeHtml(iKey)}</td>${cells}</tr>`
      );
    }
  }

  const layersHtml = contract.layers.order
    .map(
      (l, idx) =>
        `<span class="px-3 py-2 text-sm font-mono bg-surface-canvas border border-border-default rounded-sm">${escapeHtml(l)} (${(idx + 1) * 10})</span>`
    )
    .join("");

  const title = options.title ?? `kiku Contract Playground (${contract.contractHash})`;

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; connect-src 'none'; object-src 'none'; media-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none';">
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; }
    table { width: 100%; border-collapse: collapse; }
    th, td { text-align: left; border-bottom: 1px solid var(--kiku-border-default, #e4e4e7); }
    ${escapeStyleText(emitted.css)}
  </style>
</head>
<body class="bg-surface-canvas text-ink-primary">
  <header class="sticky top-0 layer-sticky bg-surface-card border border-border-default px-4 py-2 flex flex-wrap items-center justify-between gap-2">
    <span class="font-bold text-base">kiku (${escapeHtml(contract.contractHash)})</span>
    <div class="flex flex-wrap items-center gap-2">
      ${themeButtons}
    </div>
  </header>

  <main class="max-w-screen-lg mx-auto p-4 flex flex-col gap-4">
    <section class="flex flex-col gap-2">
      <h1 class="text-2xl font-bold text-ink-primary">${escapeHtml(title)}</h1>
      <p class="text-base text-ink-secondary max-w-prose">
        Zero-dependency 7-layer contract playground with live theme tokens and primitives.
      </p>
    </section>

    <section class="@container">
      <div class="grid grid-cols-1 @md:grid-cols-2 gap-4">
        <div class="bg-surface-card border border-border-default rounded-lg p-4 flex flex-col gap-2">
          <div ${renderAttrs(tabs.root)}>
            <div ${renderAttrs(tabs.list)}>
              <button ${renderAttrs(tabs.tab(0, true))}>Layers</button>
              <button ${renderAttrs(tabs.tab(1, false))}>Accordion</button>
            </div>
            <div ${renderAttrs(tabs.panel(0, true))} class="mt-4 flex flex-wrap gap-2">
              ${layersHtml}
            </div>
            <div ${renderAttrs(tabs.panel(1, false))} class="mt-4">
              <div ${renderAttrs(acc.root)}>
                <div ${renderAttrs(acc.item(0))}>
                  <button ${renderAttrs(acc.trigger(0, true))}>Why @layer kiku.*?</button>
                  <div ${renderAttrs(acc.panel(0, true))}>Disjoint layers eliminate cascade conflicts.</div>
                </div>
                <div ${renderAttrs(acc.item(1))}>
                  <button ${renderAttrs(acc.trigger(1, false))}>Zero Tailwind?</button>
                  <div ${renderAttrs(acc.panel(1, false))}>Standalone contract CSS output.</div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="bg-surface-card border border-border-default rounded-lg p-4 flex flex-col gap-4">
          <label for="pg-input" class="text-sm font-semibold text-ink-primary">Live Field Primitive</label>
          <input type="text" placeholder="Test focus ring..." ${renderAttrs(field)} />
          <div class="flex flex-wrap gap-2">
            <div ${renderAttrs(dlg.root)}>
              <button ${renderAttrs(dlg.trigger)}>Open Dialog</button>
              <div ${renderAttrs(dlg.backdrop)}></div>
              <div ${renderAttrs(dlg.panel)}>
                <h2 ${renderAttrs(dlg.title)} class="text-base font-bold text-ink-primary">Contract Dialog</h2>
                <p class="text-sm text-ink-secondary mt-4 max-w-prose">Modal Tab trapping and Escape restore are enforced automatically.</p>
                <div class="mt-4">
                  <button ${renderAttrs(dlg.close)}>Close</button>
                </div>
              </div>
            </div>

            <div ${renderAttrs(pop.root)}>
              <button ${renderAttrs(pop.trigger)}>Popover</button>
              <div ${renderAttrs(pop.positioner)}>
                <div ${renderAttrs(pop.panel)}>Viewport-clamped popover panel.</div>
              </div>
            </div>

            <div ${renderAttrs(menu.root)}>
              <button ${renderAttrs(menu.trigger)}>Menu</button>
              <div ${renderAttrs(menu.panel)}>
                <button ${renderAttrs(menu.item(0))}>Copy Token</button>
                <button ${renderAttrs(menu.item(1))}>Inspect Ratio</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>

    <section class="bg-surface-card border border-border-default rounded-lg p-6 flex flex-col gap-2">
      <h2 class="text-base font-bold text-ink-primary">WCAG Contrast Matrix</h2>
      <div class="overflow-x-auto w-full bg-surface-canvas rounded-md border border-border-default">
        <table>
          <thead>
            <tr>
              <th class="px-3 py-2 text-sm">Surface</th>
              <th class="px-3 py-2 text-sm">Ink</th>
              ${themes.map((t) => `<th class="px-3 py-2 text-sm">${escapeHtml(t)}</th>`).join("")}
            </tr>
          </thead>
          <tbody>
            ${matrixRowsHtml.join("\n            ")}
          </tbody>
        </table>
      </div>
    </section>
  </main>

  <script>
    const kikuThemes = ${JSON.stringify(themes).replace(/</g, "\\u003c")};
    for (const btn of document.querySelectorAll("[data-kiku-theme]")) {
      btn.addEventListener("click", () => {
        const next = btn.getAttribute("data-kiku-theme");
        const root = document.documentElement;
        root.classList.remove("dark");
        for (const t of kikuThemes) root.classList.remove("theme-" + t);
        if (next === "dark") root.classList.add("dark");
        else if (next && next !== "light") root.classList.add("theme-" + next);
        if (next) root.setAttribute("data-theme", next);
      });
    }
    ${KIKU_PRIMITIVES_RUNTIME_SCRIPT}
  </script>
</body>
</html>`;

  return {
    html,
    cssBytes: emitted.bytes,
    matrixRows: matrixRowsHtml.length,
    themes,
  };
}
