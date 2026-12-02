// SPDX-License-Identifier: MIT
const media = matchMedia("(prefers-color-scheme: dark)");
const root = document.documentElement;
if (!root.dataset.theme) {
  const syncTheme = () => { root.dataset.theme = media.matches ? "dark" : "light"; };
  syncTheme();
  media.addEventListener("change", syncTheme);
}
