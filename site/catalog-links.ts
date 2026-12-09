import type { ComponentEntry } from "../design-system/patterns.ts";

export const componentGroups = {
  controls: { en: "Inputs & controls", ja: "入力・操作" },
  navigation: { en: "Navigation", ja: "ナビゲーション" },
  feedback: { en: "Feedback", ja: "フィードバック" },
  surfaces: { en: "Cards & layouts", ja: "カード・レイアウト" },
  overlays: { en: "Overlays", ja: "オーバーレイ" },
  data: { en: "Data display", ja: "データ表示" },
} satisfies Record<ComponentEntry["category"], { en: string; ja: string }>;

export const componentHash = (id: string) => `#component-${id}`;
export const exhibitHash = (id: string) => `#bug=${id}`;

export const caseLinks: Readonly<Record<string, readonly string[]>> = {
  modal: ["focus-escape", "viewport-clipping"],
  "dialog-enhancement": ["focus-escape", "viewport-clipping"],
  "alert-dialog": ["focus-escape"],
  drawer: ["viewport-clipping"],
  "bottom-sheet": ["viewport-clipping"],
  buttons: ["tap-target", "missing-accessible-name"],
  "data-table": ["horizontal-overflow"],
};

export const useCaseLinks: Readonly<Record<string, readonly string[]>> = {
  modal: ["alert-dialog", "drawer", "bottom-sheet"],
  "css-tabs": ["aria-tabs"],
  "data-table": ["sort-table", "data-table-filter"],
};
