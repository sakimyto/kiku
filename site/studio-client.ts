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
import { mountKikuLiveAuditor, type LiveViolation } from "./live-auditor.ts";
import { buildBrokenDemoHtml } from "./negative-demo.ts";
import { snippetAuditPreview, snippetPreview } from "./studio-preview.ts";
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
  const previewFrame = byId<HTMLIFrameElement>("studio-preview-frame");
  const auditFrame = byId<HTMLIFrameElement>("studio-audit-frame");
  const previewMobileBtn = byId<HTMLButtonElement>("preview-mobile");
  const previewDarkBtn = byId<HTMLButtonElement>("preview-dark");
  const liveStatus = byId("live-analysis");
  const liveFindingsEl = byId("live-findings");
  const fileInput = byId<HTMLInputElement>("snippet-file");
  const fileStatus = byId("snippet-file-status");
  const fileReader = new FileReader();
  let errorCount = 0;
  let previewTheme: "light" | "dark" = "light";
  let previewMobile = false;
  let auditSeq = 0;
  let activeAuditId = "";
  let liveViolations: LiveViolation[] = [];
  const auditorUrl = new URL("/kiku-auditor.js", location.href).href;

  function renderLiveReport(violations: LiveViolation[]) {
    liveViolations = violations;
    liveStatus.dataset.errors = String(violations.length);
    liveStatus.className = "k-badge k-badge--tone-" + (violations.length ? "danger" : "success");
    liveStatus.textContent = violations.length
      ? t(`Live: ${violations.length} measured`, `実測 ${violations.length} 件`)
      : t("Live: 0 measured", "実測 0 件");
    liveFindingsEl.replaceChildren(
      ...violations.map((v) => {
        const item = el("article", "", "finding-item stack stack-tight");
        const meta = el("div", "", "tool-row");
        meta.append(
          el("span", t("LIVE", "実測"), "k-badge k-badge--tone-danger"),
          el("span", v.selector, "mono-meta"),
          el("code", v.code),
        );
        item.append(
          meta,
          el("strong", `${v.measured} (${t("expected", "基準")}: ${v.threshold})`),
          el("p", v.fix),
        );
        return item;
      }),
    );
  }

  window.addEventListener("message", (event) => {
    if (!auditFrame.contentWindow || !activeAuditId) return;
    if (event.source !== auditFrame.contentWindow || event.origin !== "null") return;
    const data = event.data as { type?: string; auditId?: string; error?: boolean; report?: { violations?: unknown } } | null;
    if (!data || data.type !== "kiku-studio-audit" || data.auditId !== activeAuditId) return;
    if (data.error) {
      liveViolations = [];
      liveFindingsEl.replaceChildren();
      liveStatus.dataset.errors = "";
      liveStatus.className = "k-badge k-badge--tone-warning";
      liveStatus.textContent = t("Live audit unavailable", "実測不可");
      return;
    }
    const list = Array.isArray(data.report?.violations) ? (data.report.violations as LiveViolation[]) : [];
    renderLiveReport(list);
  });

  let lastAuditWidth = 0;
  let lastAuditHeight = 0;
  function syncAuditDimensions() {
    const w = Math.round(previewFrame.clientWidth);
    const h = Math.round(previewFrame.clientHeight);
    if (w > 0) auditFrame.style.inlineSize = `${w}px`;
    if (h > 0) auditFrame.style.blockSize = `${h}px`;
    lastAuditWidth = w;
    lastAuditHeight = h;
  }

  function runLivePreviewAndAudit() {
    liveViolations = [];
    liveFindingsEl.replaceChildren();
    liveStatus.dataset.errors = "";
    liveStatus.className = "k-badge k-badge--tone-neutral";
    liveStatus.textContent = t("Measuring…", "実測中…");
    previewFrame.dataset.viewport = previewMobile ? "mobile" : "desktop";
    auditFrame.dataset.viewport = previewMobile ? "mobile" : "desktop";
    syncAuditDimensions();
    previewFrame.srcdoc = snippetPreview(snippet.value, previewTheme);
    activeAuditId = `a${++auditSeq}-${Date.now().toString(36)}`;
    auditFrame.srcdoc = snippetAuditPreview(snippet.value, previewTheme, auditorUrl, activeAuditId);
  }

  if (typeof ResizeObserver !== "undefined") {
    let resizeTimer = 0;
    new ResizeObserver(() => {
      const w = Math.round(previewFrame.clientWidth);
      const h = Math.round(previewFrame.clientHeight);
      if (w <= 0 || h <= 0) return;
      if (w === lastAuditWidth && h === lastAuditHeight) return;
      clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        if (!activeAuditId) return;
        syncAuditDimensions();
        activeAuditId = `a${++auditSeq}-${Date.now().toString(36)}`;
        liveViolations = [];
        liveFindingsEl.replaceChildren();
        liveStatus.dataset.errors = "";
        liveStatus.className = "k-badge k-badge--tone-neutral";
        liveStatus.textContent = t("Measuring…", "実測中…");
        auditFrame.srcdoc = snippetAuditPreview(snippet.value, previewTheme, auditorUrl, activeAuditId);
      }, 120);
    }).observe(previewFrame);
  }

  previewMobileBtn.onclick = () => {
    previewMobile = !previewMobile;
    previewMobileBtn.setAttribute("aria-pressed", String(previewMobile));
    runLivePreviewAndAudit();
  };
  previewDarkBtn.onclick = () => {
    previewTheme = previewTheme === "dark" ? "light" : "dark";
    previewDarkBtn.setAttribute("aria-pressed", String(previewTheme === "dark"));
    runLivePreviewAndAudit();
  };

  function check() {
    runLivePreviewAndAudit();
    const result = analyzeSnippet(snippet.value, lang);
    byId("changes").replaceChildren();
    const status = byId("analysis");
    errorCount = result.errors;
    status.dataset.errors = String(errorCount);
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
        const item = el("article", "", "finding-item stack stack-tight");
        const meta = el("div", "", "tool-row");
        meta.append(
          el("span", d.severity === "error" ? "ERROR" : "WARN",
            "k-badge k-badge--tone-" + (d.severity === "error" ? "danger" : "warning")),
          el("span", `L${d.line}:${d.col}`, "mono-meta"),
          el("code", d.code),
        );
        item.append(
          meta,
          el("strong", d.message),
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
  byId("load-file").onclick = () => fileInput.click();
  fileInput.onchange = () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    fileInput.value = "";
    if (fileReader.readyState === FileReader.LOADING) fileReader.abort();
    if (file.size > 100_000) {
      fileStatus.textContent = t("Choose a file up to 100 KB.", "100 KB 以下のファイルを選んでください。");
      return;
    }
    fileStatus.textContent = "";
    fileReader.readAsArrayBuffer(file);
  };
  fileReader.onload = () => {
    const bytes = new Uint8Array(fileReader.result as ArrayBuffer);
    if (bytes.includes(0)) {
      fileStatus.textContent = t("Choose a UTF-8 text file.", "UTF-8 のテキストファイルを選んでください。");
      return;
    }
    try {
      snippet.value = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      fileStatus.textContent = t("Choose a UTF-8 text file.", "UTF-8 のテキストファイルを選んでください。");
      return;
    }
    check();
    snippet.focus();
  };
  fileReader.onerror = () => {
    fileStatus.textContent = t("Could not read the file.", "ファイルを読み込めませんでした。");
  };
  fix.onclick = () => {
    const before = snippet.value;
    const beforeErrors = errorCount;
    const result = autofixSnippet(before);
    snippet.value = result.code;
    check();
    byId("changes").append(
      el("output", t(
        `${beforeErrors} errors → ${errorCount} errors`,
        `エラー ${beforeErrors} 件 → ${errorCount} 件`,
      ), "k-badge k-badge--tone-" + (errorCount ? "danger" : "success")),
      result.code === before
        ? el("p", t("Use the AI prompt for these findings.", "残った指摘には AI 指示を使えます。"))
        : codeBlock(`− ${before}\n+ ${result.code}`),
    );
  };
  bindCopy(byId("prompt"), () => {
    const basePrompt = buildAiFixPrompt(analyzeSnippet(snippet.value, lang).diagnostics, snippet.value, lang);
    if (!liveViolations.length) return basePrompt;
    const liveSection = [
      "",
      t(
        `Live rendered browser measurements (${previewMobile ? "375px" : "desktop"}, ${previewTheme} theme):`,
        `実ブラウザ測定結果（${previewMobile ? "375px モバイル" : "デスクトップ"}・${previewTheme === "dark" ? "ダーク" : "ライト"}）:`,
      ),
      ...liveViolations.map(
        (v) => `- ${v.code} on ${v.selector}: ${v.measured} (expected ${v.threshold}). ${v.fix}`,
      ),
    ].join("\n");
    return basePrompt + liveSection;
  });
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

  const sharePalette = byId<HTMLButtonElement>("share-palette");
  bindCopy(sharePalette, () => {
    const encoded = encodeShareState({ tab: "palette", brand: color.value });
    history.replaceState(null, "", "#s=" + encoded);
    return location.href;
  });

  function palette() {
    const p = generateStudioPalette(hex.value);
    const preview = byId("palette-preview"),
      matrix = byId("palette-matrix");
    preview.replaceChildren();
    matrix.replaceChildren();
    sharePalette.disabled = !p.ok;
    if (!p.ok) {
      byId("palette-status").textContent = t("Enter a valid color.", "色を正しく入力してください。");
      byId("palette-files").replaceChildren();
      return;
    }
    color.value = p.brandHex;
    byId("palette-status").textContent =
      `${p.allPassed ? "AA ✓" : "AA ×"} · ${p.minRatio}:1 ${t("minimum", "最低比")}`;
    preview.className = "studio-split";
    for (const theme of ["light", "dark"] as const) {
      const block = el("section", "", "palette-canvas");
      block.dataset.paletteTheme = theme;
      const card = el("div", "", "palette-card stack stack-tight");
      const actions = el("div", "", "tool-row");
      const ratioLabel = (surface: string, ink: string) => {
        const { ratio, passed } = p.checks.find(c => c.theme === theme && c.surface === surface && c.ink === ink)!;
        return `${ratio.toFixed(2)}:1 · ${ratio >= 7 ? "AAA" : passed ? "AA" : "×"}`;
      };
      const pair = <K extends keyof HTMLElementTagNameMap>(tag: K, label: string, surface: string, ink: string, cls = "") => {
        const node = el(tag, label + " · " + ratioLabel(surface, ink), cls);
        node.style.backgroundColor = p.surfaces[surface]![theme]!;
        node.style.color = p.inks[ink]![theme]!;
        return node;
      };
      const border = p.borders.default![theme]!;
      block.style.backgroundColor = p.surfaces.canvas![theme]!;
      block.style.borderColor = card.style.borderColor = border;
      card.style.backgroundColor = p.surfaces.card![theme]!;
      const cta = pair("button", t("Save changes", "変更を保存"), "accent", "on-accent", "palette-cta");
      cta.type = "button";
      cta.disabled = true;
      cta.style.borderColor = border;
      actions.append(
        cta,
        pair("span", t("Active", "有効"), "accent", "on-accent", "palette-accent"),
      );
      card.append(
        pair("h4", t("Workspace settings", "ワークスペース設定"), "card", "primary"),
        pair("p", t("Manage your team’s preferences.", "チームの設定を管理します。"), "card", "secondary"),
        actions,
      );
      block.append(pair("h3", theme === "light" ? t("Light", "ライト") : t("Dark", "ダーク"), "canvas", "primary"), card);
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
    const state = decodeShareState(new URLSearchParams(location.hash.slice(1)).get("s") ?? "");
    if (i >= 0 && state?.tab !== tabNames[i]) history.replaceState(null, "", "#tab=" + tabNames[i]);
  }).observe(tabButtons[0]!.parentElement!, {
    subtree: true,
    attributes: true,
    attributeFilter: ["aria-selected"],
  });

  byId("launch").onclick = () => mountKikuLiveAuditor();
  const demo = byId<HTMLIFrameElement>("live-demo-frame");
  byId("audit-sample").onclick = () => {
    demo.hidden = false;
    demo.srcdoc = buildBrokenDemoHtml(new URL("/kiku-auditor.js", location.href).href, lang);
    demo.scrollIntoView({ block: "center" });
  };
  const snippets = byId("console-snippets");
  const consoleActions = el("div", "", "tool-row");
  const loader =
    "fetch('https://kiku.sakimyto.com/kiku-auditor.js').then(r=>r.text()).then(js=>(0,eval)(js))";
  const copyLoader = control(t("Copy console loader", "コンソール用ローダーをコピー"), () => {});
  bindCopy(copyLoader, () => loader);
  consoleActions.append(copyLoader);
  snippets.append(codeBlock(loader), consoleActions);
  void fetch("/kiku-auditor.bookmarklet.txt")
    .then(async (response) => {
      if (!response.ok) throw Error();
      const url = (await response.text()).trim();
      if (!url.startsWith("javascript:")) throw Error();
      byId<HTMLAnchorElement>("live-bookmarklet").href = url;
      const js = `location.assign(${JSON.stringify(url)})`;
      const clip = control(t("Copy standalone script", "単体で動くスクリプトをコピー"), () => {});
      bindCopy(clip, () => js);
      consoleActions.append(clip);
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
