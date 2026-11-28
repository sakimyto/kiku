import { emitContractCss } from "../../src/compiler.ts";
import {
  dialogAttrs,
  fieldAttrs,
  KIKU_PRIMITIVES_RUNTIME_SCRIPT,
  menuAttrs,
  popoverAttrs,
  tabsAttrs,
} from "../../src/primitives.ts";
import type { CompiledContract } from "../../src/types.ts";

function renderAttrs(attrs: Record<string, unknown>): string {
  return Object.entries(attrs)
    .filter(([, v]) => v !== undefined && v !== false)
    .map(([k, v]) => {
      const attrName = k === "className" ? "class" : k;
      if (v === true) return attrName;
      return `${attrName}="${String(v).replace(/"/g, "&quot;")}"`;
    })
    .join(" ");
}

export function buildShowcaseHtml(contract: CompiledContract): {
  html: string;
  cssBytes: number;
  emittedLayoutRules: number;
} {
  const dlg = dialogAttrs({ id: "showcase-dlg", closeLabel: "Close dialog" });
  const pop = popoverAttrs({ id: "showcase-pop" });
  const tabs = tabsAttrs({ id: "showcase-tabs" });
  const menu = menuAttrs({ id: "showcase-menu" });
  const field = fieldAttrs({ id: "showcase-search" });

  const layoutUtilities = [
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
    "px-3",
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
    "text-2xl",
    "text-base",
    "text-sm",
    "font-bold",
    "font-semibold",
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
    usedUtilities: layoutUtilities,
  });

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>kiku Zero-Tailwind Showcase</title>
  <style>
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; }
    ${emitted.css}
  </style>
</head>
<body class="bg-surface-canvas text-ink-primary">
  <header class="sticky top-0 layer-sticky bg-surface-card border border-border-default p-4 flex items-center justify-between">
    <span class="font-bold text-base">kiku showcase (zero Tailwind)</span>
    <span class="text-sm text-ink-secondary">7-layer contract CSS</span>
  </header>

  <main class="max-w-screen-lg mx-auto p-6 flex flex-col gap-4">
    <section class="flex flex-col gap-2">
      <h1 class="text-2xl font-bold text-ink-primary">Contract-First Interactive Architecture</h1>
      <p class="text-base text-ink-secondary max-w-prose">
        This page compiles its entire visual system, dark mode tokens, container queries, z-index layers, and reduced-motion rules directly from kiku.contract.ts with zero Tailwind CSS runtime or build dependency.
      </p>
    </section>

    <section class="@container">
      <div class="grid grid-cols-1 @md:grid-cols-2 gap-4">
        <div class="bg-surface-card border border-border-default rounded-lg p-6 flex flex-col gap-4">
          <label for="showcase-search" class="text-sm font-semibold text-ink-primary">Filter components</label>
          <input type="search" placeholder="Search contracts..." ${renderAttrs(field)} />

          <div class="flex flex-wrap gap-2">
            <div ${renderAttrs(dlg.root)}>
              <button ${renderAttrs(dlg.trigger)}>Open Settings Modal</button>
              <div ${renderAttrs(dlg.backdrop)}></div>
              <div ${renderAttrs(dlg.panel)}>
                <h2 ${renderAttrs(dlg.title)} class="text-base font-bold mb-2">Contract Settings</h2>
                <p class="text-sm text-ink-secondary mb-2">
                  Focus stays trapped inside this modal and returns to the trigger on Escape.
                </p>
                <button ${renderAttrs(dlg.close)}>Close Modal</button>
              </div>
            </div>

            <div ${renderAttrs(pop.root)}>
              <button ${renderAttrs(pop.trigger)}>Toggle Inspector</button>
              <div ${renderAttrs(pop.positioner)}>
                <div ${renderAttrs(pop.panel)}>
                  <p class="text-sm text-ink-primary">Viewport-clamped popover panel</p>
                </div>
              </div>
            </div>

            <div ${renderAttrs(menu.root)}>
              <button ${renderAttrs(menu.trigger)}>Actions Menu</button>
              <div ${renderAttrs(menu.panel)}>
                <button type="button" ${renderAttrs(menu.item(0))}>Run Static Check</button>
                <button type="button" ${renderAttrs(menu.item(1))}>Verify Live DOM</button>
                <button type="button" ${renderAttrs(menu.item(2))}>Export Contract CSS</button>
              </div>
            </div>
          </div>
        </div>

        <div class="bg-surface-card border border-border-default rounded-lg p-6 flex flex-col gap-4" ${renderAttrs(tabs.root)}>
          <div ${renderAttrs(tabs.list)}>
            <button type="button" ${renderAttrs(tabs.tab(0, true))}>Tokens</button>
            <button type="button" ${renderAttrs(tabs.tab(1, false))}>Layers</button>
            <button type="button" ${renderAttrs(tabs.tab(2, false))}>Motion</button>
          </div>
          <div ${renderAttrs(tabs.panel(0, true))}>
            <p class="text-sm text-ink-primary">Surfaces, inks, and borders compile to CSS custom properties with automatic dark mode contrast.</p>
          </div>
          <div ${renderAttrs(tabs.panel(1, false))}>
            <p class="text-sm text-ink-primary">Layers replace magic z-index integers with ordered semantic tiers.</p>
          </div>
          <div ${renderAttrs(tabs.panel(2, false))}>
            <p class="text-sm text-ink-primary">Motion tokens honor prefers-reduced-motion inside the state cascade layer.</p>
          </div>
        </div>
      </div>
    </section>
  </main>

  <script>${KIKU_PRIMITIVES_RUNTIME_SCRIPT}</script>
</body>
</html>`;

  return {
    html,
    cssBytes: emitted.bytes,
    emittedLayoutRules: emitted.emittedLayoutRules,
  };
}
