import {
  analyzeSnippet,
  autofixSnippet,
  buildAiFixPrompt,
  convertDesignTokens,
  decodeShareState,
  encodeShareState,
  generateStudioPalette,
  STUDIO_SAMPLES as samples,
} from "./studio-engine.ts";
import { mountKikuLiveAuditor } from "./live-auditor.ts";
import { bindCopy, byId, codeBlock, control, el, fileActions, lang, t } from "./service-ui.ts";

const fileInfo = {
  themeCss: ["theme.css", "theme.css"],
  contractTs: ["kiku.contract.ts", "kiku.contract.ts"],
  dtcgJson: ["tokens.json", "tokens.json"],
  swiftUi: ["SwiftUI", "Tokens.swift"],
  compose: ["Compose", "Tokens.kt"],
  tailwindV4Css: ["Tailwind v4", "theme.css"],
} as const;
type FileKey = keyof typeof fileInfo;
function showFiles(id: string, outputs: Partial<Record<FileKey, string>>) {
  const root = byId(id);
  const select = el("select", "", "k-input");
  select.setAttribute("aria-label", t("Output format", "出力形式"));
  for (const key of Object.keys(outputs) as FileKey[]) {
    const opt = el(
      "option",
      key === "dtcgJson" && id === "convert-files" ? "DTCG JSON" : fileInfo[key][0],
    );
    opt.value = key;
    select.append(opt);
  }
  const key = () => select.value as FileKey;
  const previous = root.dataset.selected as FileKey;
  if (outputs[previous]) select.value = previous;
  const value = () => outputs[key()]!;
  const pre = codeBlock(value());
  select.onchange = () => {
    root.dataset.selected = key();
    pre.textContent = value();
  };
  root.replaceChildren(
    select,
    pre,
    fileActions(() => fileInfo[key()][1], value),
  );
}

document.addEventListener("DOMContentLoaded", () => {
  const snippet = byId<HTMLTextAreaElement>("snippet");
  const hex = byId<HTMLInputElement>("hex");
  const color = byId<HTMLInputElement>("brand");
  const tokens = byId<HTMLTextAreaElement>("tokens");
  const format = byId<HTMLSelectElement>("format");
  const fix = byId<HTMLButtonElement>("fix");
  function check() {
    const result = analyzeSnippet(snippet.value, lang);
    byId("changes").replaceChildren();
    const status = byId("analysis");
    status.dataset.errors = String(result.errors);
    status.className =
      "k-badge k-badge--tone-" + (result.errors ? "danger" : result.warnings ? "warning" : "success");
    status.textContent = result.diagnostics.length
      ? t(
          `${result.errors} errors · ${result.warnings} warnings`,
          `エラー ${result.errors} 件・警告 ${result.warnings} 件`,
        )
      : t("All clear", "指摘なし");
    fix.disabled = !result.diagnostics.length;
    byId("findings").replaceChildren(
      ...result.diagnostics.map((d) => {
        const item = el("div", "", "stack stack-tight");
        item.append(
          el("span", d.code, "k-badge"),
          el("strong", `L${d.line}:${d.col} · ${d.message}`),
          el("p", d.fixHint),
        );
        return item;
      }),
    );
  }
  for (const key of ["brokenModal", "contrastZIndex", "conflictingFlex"] as const)
    byId(key).onclick = () => {
      snippet.value = samples[key];
      check();
    };
  snippet.oninput = check;
  fix.onclick = () => {
    const before = snippet.value;
    const result = autofixSnippet(before);
    snippet.value = result.code;
    check();
    byId("changes").append(
      result.code === before
        ? el("p", t("Use the AI prompt for these findings.", "残った指摘には AI 指示を使えます。"))
        : codeBlock(`− ${before}\n+ ${result.code}`),
    );
  };
  bindCopy(byId("prompt"), () =>
    buildAiFixPrompt(analyzeSnippet(snippet.value, lang).diagnostics, snippet.value, lang),
  );
  bindCopy(byId("share"), () => {
    const encoded = encodeShareState({ tab: "check", code: snippet.value });
    if (!encoded) {
      byId("changes").textContent = t(
        "Snippet exceeds the share link limit.",
        "コードが共有 URL の上限を超えています。",
      );
      return "";
    }
    history.replaceState(null, "", "#s=" + encoded);
    return location.href;
  });

  function palette() {
    const p = generateStudioPalette(hex.value);
    const preview = byId("palette-preview"),
      matrix = byId("palette-matrix");
    preview.replaceChildren();
    matrix.replaceChildren();
    if (!p.ok) {
      byId("palette-status").textContent = t("Enter a valid color.", "色を正しく入力してください。");
      byId("palette-files").replaceChildren();
      return;
    }
    color.value = p.brandHex;
    byId("palette-status").textContent =
      `${p.allPassed ? "AA ✓" : "AA ×"} · ${p.minRatio}:1 ${t("minimum", "最低比")}`;
    preview.className = "studio-split";
    for (const theme of ["light", "dark"]) {
      const block = el("section", "", "stack stack-tight");
      block.append(el("h3", theme === "light" ? t("Light", "ライト") : t("Dark", "ダーク")));
      for (const surface of ["canvas", "card", "accent"]) {
        const bg = p.surfaces[surface]![theme]!,
          ink = p.inks[surface === "accent" ? "on-accent" : "primary"]![theme]!;
        const cell = el("div", `${surface} · ${bg}`, "tool-color");
        cell.style.backgroundColor = bg;
        cell.style.color = ink;
        block.append(cell);
      }
      preview.append(block);
    }
    const details = el("details"),
      table = el("table");
    details.append(el("summary", t("Contrast matrix", "コントラスト一覧")), table);
    const head = table.createTHead().insertRow();
    for (const name of [t("Pair", "配色"), t("Ratio", "比率"), "WCAG"]) head.append(el("th", name));
    const body = table.createTBody();
    for (const c of p.checks) {
      const tr = body.insertRow();
      tr.insertCell().textContent = `${c.theme} · ${c.surface} / ${c.ink}`;
      tr.insertCell().textContent = c.ratio + ":1";
      tr.insertCell().append(el("span", c.ratio >= 7 ? "AAA" : c.passed ? "AA" : "×", "k-badge"));
    }
    matrix.append(details);
    showFiles("palette-files", p.outputs);
  }
  byId("brands").className = "tool-row";
  for (const { name, hex: brand } of samples.palette) {
    const b = control(name, () => {
      hex.value = brand;
      palette();
    });
    const p = generateStudioPalette(brand);
    if (p.ok) {
      b.style.backgroundColor = p.surfaces.accent!.light!;
      b.style.color = p.inks["on-accent"]!.light!;
    }
    byId("brands").append(b);
  }
  hex.oninput = palette;
  color.oninput = () => {
    hex.value = color.value;
    palette();
  };

  function convert() {
    const result = convertDesignTokens(
      tokens.value,
      format.value as Parameters<typeof convertDesignTokens>[1],
    );
    byId("convert-status").textContent = result.ok
      ? `${result.detectedFormat.toUpperCase()} · ${result.tokenCount} ${t("tokens", "トークン")} · AA ${result.contrast.passed}/${result.contrast.pairsChecked}`
      : result.error;
    if (result.ok) showFiles("convert-files", result.outputs);
    else byId("convert-files").replaceChildren();
  }
  for (const key of ["cssVars", "dtcgJson", "figmaJson"] as const)
    byId(key).onclick = () => {
      tokens.value = samples[key];
      format.value = "auto";
      convert();
    };
  tokens.oninput = format.onchange = convert;

  const tabNames = ["check", "palette", "convert", "live"];
  const tabButtons = tabNames.map((_, i) => byId("studio-tab-" + i));
  function restore() {
    const hash = new URLSearchParams(location.hash.slice(1));
    const state = decodeShareState(hash.get("s") ?? "");
    if (state?.code !== undefined) {
      snippet.value = state.code;
      check();
    }
    if (state?.brand !== undefined) {
      hex.value = state.brand;
      palette();
    }
    if (state?.tokens !== undefined) {
      tokens.value = state.tokens;
      convert();
    }
    const tab = tabNames.indexOf(state?.tab ?? hash.get("tab") ?? "check");
    if (tab >= 0 && tabButtons[tab]!.getAttribute("aria-selected") !== "true") tabButtons[tab]!.click();
  }
  snippet.value = samples.brokenModal;
  check();
  hex.value = samples.palette[0].hex;
  palette();
  tokens.value = samples.cssVars;
  convert();
  restore();
  window.addEventListener("hashchange", restore);
  new MutationObserver(() => {
    const i = tabButtons.findIndex((b) => b.getAttribute("aria-selected") === "true");
    if (i >= 0 && !(i === 0 && location.hash.startsWith("#s=")))
      history.replaceState(null, "", "#tab=" + tabNames[i]);
  }).observe(tabButtons[0]!.parentElement!, {
    subtree: true,
    attributes: true,
    attributeFilter: ["aria-selected"],
  });

  byId("launch").onclick = () => mountKikuLiveAuditor();
  const snippets = byId("console-snippets");
  const loader =
    "fetch('https://kiku.sakimyto.com/kiku-auditor.js').then(r=>r.text()).then(js=>(0,eval)(js))";
  const copyLoader = control(t("Copy console loader", "コンソール用ローダーをコピー"), () => {});
  bindCopy(copyLoader, () => loader);
  snippets.append(codeBlock(loader), copyLoader);
  void fetch("/kiku-auditor.bookmarklet.txt")
    .then(async (response) => {
      if (!response.ok) throw Error();
      const url = (await response.text()).trim();
      if (!url.startsWith("javascript:")) throw Error();
      byId<HTMLAnchorElement>("live-bookmarklet").href = url;
      const js = `location.assign(${JSON.stringify(url)})`;
      const clip = control(t("Copy self-contained script", "単体で動くスクリプトをコピー"), () => {});
      bindCopy(clip, () => js);
      snippets.append(clip);
    })
    .catch(() =>
      snippets.append(
        el(
          "p",
          t(
            "Bookmarklet unavailable. Use the console loader.",
            "ブックマークレットを取得できません。ローダーを利用してください。",
          ),
        ),
      ),
    );
});
