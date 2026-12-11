import { contrastRatio, parseCssColor } from "../src/color.ts";
import {
  analyzeSnippet,
  apcaLc,
  autofixWithLiveViolations,
  buildAiFixPrompt,
  buildHealthBadgeSvg,
  buildStudioAuditMarkdown,
  buildUnifiedSnippetDiff,
  computeStudioHealthScore,
  convertDesignTokens,
  decodeShareState,
  encodeShareState,
  generateStudioPalette,
  simulateCvdHex,
  solvePairContrastHex,
  STUDIO_SAMPLES as samples,
  type CvdMode,
  type StudioDiagnostic,
  type StudioLiveState,
} from "./studio-engine.ts";
import { mountKikuLiveAuditor, type LiveViolation } from "./live-auditor.ts";
import { buildBrokenDemoHtml } from "./negative-demo.ts";
import { saveStudioHandoff, studioTabs, takeStudioHandoff, type StudioDraft } from "./studio-handoff.ts";
import { paletteMiniAppPreview, snippetAuditPreview, snippetPreview } from "./studio-preview.ts";
import { bindCopy, byId, clearCopyFeedback, codeBlock, control, el, fileActions, lang, t } from "./service-ui.ts";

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
  const urlInput = byId<HTMLInputElement>("audit-target-url");
  const fix = byId<HTMLButtonElement>("fix");
  const undoBtn = byId<HTMLButtonElement>("undo-fix");
  const peekBeforeBtn = byId<HTMLButtonElement>("peek-before");
  const repairReview = byId("repair-review");
  const repairProof = byId("repair-proof");
  const exportReportBtn = byId<HTMLButtonElement>("export-report");
  const exportStatus = byId("export-status");
  const retryLiveBtn = byId<HTMLButtonElement>("retry-live");
  const previewFrame = byId<HTMLIFrameElement>("studio-preview-frame");
  const auditFrame = byId<HTMLIFrameElement>("studio-audit-frame");
  const previewSize = byId("preview-size");
  const previewMobileBtn = byId<HTMLButtonElement>("preview-mobile");
  const previewDarkBtn = byId<HTMLButtonElement>("preview-dark");
  const previewXrayBtn = byId<HTMLButtonElement>("preview-xray");
  const copyBadgeBtn = byId<HTMLButtonElement>("copy-badge");
  const analysisBadge = byId("analysis");
  const liveStatus = byId("live-analysis");
  const healthBadge = byId("studio-health");
  const liveFindingsEl = byId("live-findings");
  const fileInput = byId<HTMLInputElement>("snippet-file");
  const fileStatus = byId("snippet-file-status");
  const fileReader = new FileReader();
  let errorCount = 0;
  let warningCount = 0;
  let lastDiagnostics: StudioDiagnostic[] = [];
  let previewTheme: "light" | "dark" = "light";
  let previewMobile = false;
  let previewXray = false;
  let auditSeq = 0;
  let activeAuditId = "";
  let liveAuditState: StudioLiveState = "pending";
  let liveViolations: LiveViolation[] = [];
  let highlightedSelector = "";
  let highlightedKey = "";
  let peekingBefore = false;
  let lastAuditWidth = 0;
  let lastAuditHeight = 0;
  let resizeTimer = 0;
  let auditTimer = 0;
  type Measurement = {
    width: number; height: number; theme: "light" | "dark"; live: number; total: number;
  };
  type Repair = { before: string; measurement: Measurement | null };
  let repair: Repair | undefined;
  const undoStack: string[] = [];
  const auditorUrl = new URL("/kiku-auditor.js", location.href).href;

  const auditMatchesPreview = () =>
    lastAuditWidth > 0 && lastAuditHeight > 0 &&
    lastAuditWidth === previewFrame.clientWidth && lastAuditHeight === previewFrame.clientHeight;
  // Output actions can run before ResizeObserver delivers a new viewport.
  const currentLiveState = (): StudioLiveState => auditMatchesPreview() ? liveAuditState : "pending";
  const canFix = () =>
    liveAuditState !== "pending" && auditMatchesPreview() && !!(lastDiagnostics.length || liveViolations.length);

  function renderPreview() {
    const before = peekingBefore && repair;
    const title = before ? t("Before fix", "修正前") : repair ? t("After fix", "修正後") : t("Preview", "プレビュー");
    byId("preview-title").textContent = title;
    previewFrame.title = title;
    peekBeforeBtn.setAttribute("aria-pressed", String(!!before));
    previewFrame.srcdoc = snippetPreview(before ? before.before : snippet.value, previewTheme, before ? "" : highlightedSelector, previewXray);
  }

  function updateRepairReview() {
    const baseline = repair?.measurement;
    const comparable = baseline && baseline.theme === previewTheme &&
      baseline.width === previewFrame.clientWidth && baseline.height === previewFrame.clientHeight;
    repairReview.hidden = !repair;
    let text = "";
    if (repair) {
      if (!baseline) {
        text = t("No browser measurement before the fix.", "修正前のブラウザ実測なし。");
      } else if (!comparable) {
        text = t("Return to the original preview size and theme to compare measurements.", "元のプレビューサイズと明暗表示に戻すと実測結果を比較できます。");
      } else if (liveAuditState === "pending" || !auditMatchesPreview()) {
        text = t("Rechecking the fix in the browser…", "修正後のコードをブラウザで再検査中…");
      } else if (liveAuditState === "unavailable") {
        text = t("Browser recheck unavailable. The fix has not been verified.", "ブラウザで再検査できなかったため、修正結果は未確認です。");
      } else {
        const size = `${baseline.width} × ${baseline.height}px`;
        const theme = baseline.theme === "dark" ? t("Dark", "ダーク") : t("Light", "ライト");
        text = t(
          `Browser findings: ${baseline.live} → ${liveViolations.length} · ${size} · ${theme}`,
          `ブラウザ実測 ${baseline.live} → ${liveViolations.length} 件 · ${size} · ${theme}`,
        );
      }
    }
    if (peekingBefore) {
      text += t(" The editor and findings still show the code after the fix.", " エディターと指摘一覧は修正後のコードを表示しています。");
      analysisBadge.className = "k-badge k-badge--tone-neutral";
      analysisBadge.textContent = comparable
        ? t(`${baseline.total} before`, `修正前 ${baseline.total} 件`)
        : t("No matching measurement", "同じ条件の実測なし");
    }
    if (repairProof.textContent !== text) repairProof.textContent = text;
  }

  function updateHealthBadge() {
    const measured = currentLiveState() === "ready";
    retryLiveBtn.hidden = liveAuditState !== "unavailable";
    copyBadgeBtn.disabled = !measured;
    const exportNotes = [];
    if (peekingBefore) exportNotes.push(t(
      "Sharing and exports use the code after the fix.", "共有・書き出しの対象は修正後のコードです。",
    ));
    if (!measured) exportNotes.push(t(
      "The report includes code checks only. Scores and badges require a completed browser check.",
      "レポートにはコード検査の結果のみを記載します。スコアとバッジは実測完了後に利用できます。",
    ));
    exportStatus.hidden = exportNotes.length === 0;
    exportStatus.textContent = exportNotes.join(" ");
    if (measured) {
      const health = computeStudioHealthScore(errorCount, warningCount, liveViolations.length);
      healthBadge.dataset.score = String(health.score);
      healthBadge.dataset.grade = health.grade;
      healthBadge.className = "k-badge k-badge--tone-" + health.tone;
      healthBadge.textContent = t(
        `Score ${health.score}/100 (${health.grade})`,
        `スコア ${health.score}/100 (${health.grade})`,
      );
    } else {
      delete healthBadge.dataset.score;
      delete healthBadge.dataset.grade;
      healthBadge.className = "k-badge k-badge--tone-neutral";
      healthBadge.textContent = "";
      clearCopyFeedback(copyBadgeBtn);
    }
    const totalIssues = errorCount + warningCount + liveViolations.length;
    const hasError = errorCount > 0 || liveViolations.length > 0;
    analysisBadge.dataset.errors = String(errorCount);
    analysisBadge.dataset.liveState = liveAuditState;
    if (totalIssues > 0) {
      analysisBadge.className = "k-badge k-badge--tone-" + (hasError ? "danger" : "warning");
      analysisBadge.textContent =
        liveAuditState === "pending"
          ? t(
              `${totalIssues} issue${totalIssues === 1 ? "" : "s"} · checking…`,
              `問題 ${totalIssues} 件・検査中…`,
            )
          : liveAuditState === "unavailable"
            ? t(
                `${totalIssues} static · live check unavailable`,
                `問題 ${totalIssues} 件（実測不可）`,
              )
            : t(
                `${totalIssues} issue${totalIssues === 1 ? "" : "s"} found`,
                `問題 ${totalIssues} 件`,
              );
    } else if (liveAuditState === "pending") {
      analysisBadge.className = "k-badge k-badge--tone-neutral";
      analysisBadge.textContent = t("Checking…", "検査中…");
    } else if (liveAuditState === "unavailable") {
      analysisBadge.className = "k-badge k-badge--tone-warning";
      analysisBadge.textContent = t("Live check unavailable", "実測不可");
    } else {
      analysisBadge.className = "k-badge k-badge--tone-success";
      analysisBadge.textContent = t("0 issues ✓", "問題なし ✓");
    }
    fix.setAttribute("aria-disabled", String(!canFix()));
    fix.textContent = liveAuditState === "unavailable"
      ? t("Auto-fix code checks", "コードの指摘を自動修正") : t("Auto-fix all", "一括で自動修正");
    updateRepairReview();
  }

  function renderLiveReport(violations: LiveViolation[]) {
    liveViolations = violations;
    if (highlightedKey && !violations.some((v) => `${v.code}@${v.selector}` === highlightedKey)) {
      highlightedSelector = "";
      highlightedKey = "";
    }
    liveStatus.dataset.errors = String(violations.length);
    liveStatus.className = "k-badge k-badge--tone-" + (violations.length ? "danger" : "success");
    liveStatus.textContent = violations.length
      ? t(`Live: ${violations.length} measured`, `実測 ${violations.length} 件`)
      : t("Live: 0 measured", "実測 0 件");
    liveFindingsEl.replaceChildren(
      ...violations.map((v) => {
        const item = el("article", "", "finding-item stack stack-tight");
        const key = `${v.code}@${v.selector}`;
        const isHi = highlightedKey === key;
        item.dataset.highlighted = String(isHi);
        const meta = el("div", "", "tool-row");
        meta.append(
          el("span", t("LIVE", "実測"), "k-badge k-badge--tone-danger"),
          el("span", v.selector, "mono-meta"),
          el("code", v.code),
        );
        const hiBtn = el(
          "button",
          isHi ? t("Clear highlight", "強調解除") : t("Highlight", "要素を強調"),
          "k-button k-button--variant-secondary k-button--size-sm hover:underline focus-visible:outline-2 disabled:border-dashed",
        );
        hiBtn.type = "button";
        hiBtn.setAttribute("aria-pressed", String(isHi));
        hiBtn.onclick = () => {
          peekingBefore = false;
          if (highlightedKey === key) {
            highlightedKey = "";
            highlightedSelector = "";
          } else {
            highlightedKey = key;
            highlightedSelector = v.selector;
          }
          renderPreview();
          renderLiveReport(liveViolations);
        };
        const cardActions = el("div", "", "tool-row");
        cardActions.append(hiBtn);
        if (
          v.code === "POSITIVE_TABINDEX" ||
          v.code === "INVALID_ARIA_STATE" ||
          v.code === "TAP_TARGET_TOO_SMALL" ||
          v.code === "MISSING_ACCESSIBLE_NAME" ||
          v.code === "COMPUTED_CONTRAST_FAIL" ||
          v.code === "BROKEN_ARIA_REFERENCE" ||
          v.code === "HORIZONTAL_OVERFLOW" ||
          v.code === "VIEWPORT_CLIPPING" ||
          (v.code === "BROKEN_MEDIA" && v.measured.includes("distortion"))
        ) {
          const fixOneBtn = el(
            "button",
            t("Fix this", "これを修正"),
            "k-button k-button--variant-primary k-button--size-sm hover:underline focus-visible:outline-2 disabled:border-dashed",
          );
          fixOneBtn.type = "button";
          fixOneBtn.dataset.fixCode = v.code;
          fixOneBtn.onclick = () => {
            if (canFix() && applyRepair([v])) peekBeforeBtn.focus();
          };
          cardActions.append(fixOneBtn);
        }
        item.append(
          meta,
          el("strong", `${v.measured} (${t("expected", "基準")}: ${v.threshold})`),
          el("p", v.fix),
          cardActions,
        );
        return item;
      }),
    );
    updateHealthBadge();
  }

  window.addEventListener("message", (event) => {
    if (!auditFrame.contentWindow || !activeAuditId) return;
    if (event.source !== auditFrame.contentWindow || event.origin !== "null") return;
    const data = event.data as { type?: string; auditId?: string; error?: boolean; report?: { violations?: unknown } } | null;
    if (!data || data.type !== "kiku-studio-audit" || data.auditId !== activeAuditId ||
      liveAuditState !== "pending" || !auditMatchesPreview()) return;
    clearTimeout(auditTimer);
    if (data.error || !Array.isArray(data.report?.violations)) {
      markAuditUnavailable();
      return;
    }
    liveAuditState = "ready";
    renderLiveReport(data.report.violations as LiveViolation[]);
  });

  function markAuditPending() {
    clearTimeout(resizeTimer);
    clearTimeout(auditTimer);
    activeAuditId = "";
    liveAuditState = "pending";
    liveViolations = [];
    liveFindingsEl.replaceChildren();
    liveStatus.dataset.errors = "";
    liveStatus.className = "k-badge k-badge--tone-neutral";
    liveStatus.textContent = t("Measuring…", "実測中…");
    updateHealthBadge();
  }

  function markAuditUnavailable() {
    liveStatus.className = "k-badge k-badge--tone-warning";
    liveStatus.textContent = t("Live audit unavailable", "実測不可");
    liveAuditState = "unavailable";
    updateHealthBadge();
  }

  function runLiveAudit() {
    markAuditPending();
    const { clientWidth: w, clientHeight: h } = previewFrame;
    if (!w || !h) return;
    auditFrame.style.inlineSize = `${w}px`;
    auditFrame.style.blockSize = `${h}px`;
    previewSize.textContent = `${w}px`;
    lastAuditWidth = w;
    lastAuditHeight = h;
    activeAuditId = `a${++auditSeq}-${Date.now().toString(36)}`;
    auditFrame.srcdoc = snippetAuditPreview(snippet.value, previewTheme, auditorUrl, activeAuditId);
    // A stalled script must not block the explicitly static repair indefinitely.
    auditTimer = window.setTimeout(markAuditUnavailable, 5000);
  }

  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(() => {
      const { clientWidth: w, clientHeight: h } = previewFrame;
      if (w <= 0 || h <= 0) {
        if (liveAuditState === "pending") markAuditPending();
        return;
      }
      if (auditMatchesPreview() && activeAuditId) return;
      markAuditPending();
      resizeTimer = window.setTimeout(runLiveAudit, 120);
    }).observe(previewFrame);
  }

  retryLiveBtn.onclick = () => {
    byId("preview-title").focus({ preventScroll: true });
    runLiveAudit();
  };
  previewMobileBtn.onclick = () => {
    previewMobile = !previewMobile;
    previewMobileBtn.setAttribute("aria-pressed", String(previewMobile));
    previewFrame.dataset.viewport = previewMobile ? "mobile" : "desktop";
    runLiveAudit();
  };
  previewDarkBtn.onclick = () => {
    previewTheme = previewTheme === "dark" ? "light" : "dark";
    previewDarkBtn.setAttribute("aria-pressed", String(previewTheme === "dark"));
    renderPreview();
    runLiveAudit();
  };
  previewXrayBtn.onclick = () => {
    previewXray = !previewXray;
    previewXrayBtn.setAttribute("aria-pressed", String(previewXray));
    previewFrame.dataset.xray = String(previewXray);
    renderPreview();
  };
  bindCopy(copyBadgeBtn, () => currentLiveState() === "ready"
    ? buildHealthBadgeSvg(computeStudioHealthScore(errorCount, warningCount, liveViolations.length))
    : "");

  function check(nextRepair?: Repair) {
    repair = nextRepair;
    peekingBefore = false;
    highlightedSelector = "";
    highlightedKey = "";
    previewFrame.dataset.viewport = previewMobile ? "mobile" : "desktop";
    renderPreview();
    const result = analyzeSnippet(snippet.value, lang);
    lastDiagnostics = result.diagnostics;
    byId("changes").replaceChildren();
    errorCount = result.errors;
    warningCount = result.warnings;
    runLiveAudit();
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
  function resetUndoHistory() {
    undoStack.length = 0;
    undoBtn.hidden = true;
  }
  const scenarioSelect = byId<HTMLSelectElement>("studio-scenario");
  scenarioSelect.onchange = () => {
    const key = scenarioSelect.value as
      | "brokenModal"
      | "contrastZIndex"
      | "conflictingFlex"
      | "aiFormA11y"
      | "mobileTapOverflow"
      | "darkCardContrast";
    if (!key || !(key in samples)) return;
    resetUndoHistory();
    snippet.value = samples[key];
    previewMobile = key === "mobileTapOverflow";
    previewMobileBtn.setAttribute("aria-pressed", String(previewMobile));
    check();
  };
  snippet.oninput = () => check();
  snippet.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && canFix()) {
      event.preventDefault();
      fix.click();
    } else if (event.altKey && event.shiftKey && (event.code === "KeyZ" || event.key.toLowerCase() === "z") && !undoBtn.hidden) {
      event.preventDefault();
      undoBtn.click();
    }
  });
  function loadSnippetFile(file: File) {
    if (fileReader.readyState === FileReader.LOADING) fileReader.abort();
    if (file.size > 100_000) {
      fileStatus.textContent = t("Choose a file up to 100 KB.", "100 KB 以下のファイルを選んでください。");
      return;
    }
    fileStatus.textContent = "";
    fileReader.readAsArrayBuffer(file);
  }
  byId("load-file").onclick = () => fileInput.click();
  fileInput.onchange = () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    fileInput.value = "";
    loadSnippetFile(file);
  };
  snippet.addEventListener("dragover", (event) => {
    event.preventDefault();
    snippet.classList.add("is-dragover");
  });
  snippet.addEventListener("dragleave", () => {
    snippet.classList.remove("is-dragover");
  });
  snippet.addEventListener("drop", (event) => {
    event.preventDefault();
    snippet.classList.remove("is-dragover");
    const file = event.dataTransfer?.files?.[0];
    if (file) loadSnippetFile(file);
  });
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
  function applyRepair(violations: LiveViolation[]) {
    const before = snippet.value;
    const beforeErrors = errorCount;
    const result = autofixWithLiveViolations(before, violations);
    const changesEl = byId("changes");
    if (result.code === before) {
      changesEl.replaceChildren(el(
        "output",
        t("No automatic change. Use the AI prompt for the remaining findings.", "自動で修正できる箇所はありません。残った指摘には AI 修正指示を使えます。"),
      ));
      return false;
    }
    const measurement = liveAuditState === "ready" ? {
      width: lastAuditWidth,
      height: lastAuditHeight,
      theme: previewTheme,
      live: liveViolations.length,
      total: errorCount + warningCount + liveViolations.length,
    } : null;
    undoStack.push(before);
    undoBtn.hidden = false;
    snippet.value = result.code;
    check({ before, measurement });
    const summaryText = t(`Code errors: ${beforeErrors} → ${errorCount}`, `コード検査のエラー ${beforeErrors} → ${errorCount} 件`);
    const diffText = buildUnifiedSnippetDiff(before, result.code);
    changesEl.append(
      el("output", summaryText, "k-badge k-badge--tone-neutral"),
    );
    const copyDiffBtn = el(
      "button",
      t("Copy .diff", ".diff をコピー"),
      "k-button k-button--variant-secondary k-button--size-sm hover:underline focus-visible:outline-2 disabled:border-dashed",
    );
    copyDiffBtn.type = "button";
    copyDiffBtn.id = "copy-diff";
    bindCopy(copyDiffBtn, () => diffText);
    changesEl.append(copyDiffBtn, codeBlock(diffText));
    return true;
  }
  fix.onclick = () => {
    if (canFix()) applyRepair(liveViolations);
  };
  undoBtn.onclick = () => {
    const prev = undoStack.pop();
    if (prev === undefined) return;
    undoBtn.hidden = undoStack.length === 0;
    snippet.value = prev;
    check();
    fileStatus.textContent = "";
    snippet.focus();
  };
  peekBeforeBtn.onclick = () => {
    if (!repair) return;
    peekingBefore = !peekingBefore;
    renderPreview();
    updateHealthBadge();
  };
  exportReportBtn.onclick = () => {
    const md = buildStudioAuditMarkdown({
      code: snippet.value,
      diagnostics: lastDiagnostics,
      liveState: currentLiveState(),
      liveViolations,
      viewportWidth: previewFrame.clientWidth,
      theme: previewTheme,
      lang,
    });
    const url = URL.createObjectURL(new Blob([md], { type: "text/markdown;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "kiku-audit-report.md";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  bindCopy(byId("prompt"), () => {
    const basePrompt = buildAiFixPrompt(analyzeSnippet(snippet.value, lang).diagnostics, snippet.value, lang);
    if (!liveViolations.length) return basePrompt;
    const liveSection = [
      "",
      t(
        `Live rendered browser measurements (${lastAuditWidth}px, ${previewTheme} theme):`,
        `実ブラウザ測定結果（${lastAuditWidth}px・${previewTheme === "dark" ? "ダーク" : "ライト"}）:`,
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
  const copyPaletteCss = byId<HTMLButtonElement>("copy-palette-css");
  let lastPaletteThemeCss = "";
  bindCopy(copyPaletteCss, () => lastPaletteThemeCss);
  bindCopy(sharePalette, () => {
    const encoded = encodeShareState({ tab: "palette", brand: color.value });
    history.replaceState(null, "", "#s=" + encoded);
    return location.href;
  });

  let cvdMode: CvdMode = "none";
  let liveAppTheme: "light" | "dark" = "light";
  const cvdControls = byId("cvd-controls");
  const cvdModes: readonly (readonly [CvdMode, string, string])[] = [
    ["none", "Normal", "通常視"],
    ["protanopia", "Protan (P)", "P型 (1型)"],
    ["deuteranopia", "Deutan (D)", "D型 (2型)"],
    ["tritanopia", "Tritan (T)", "T型 (3型)"],
    ["achromatopsia", "Mono", "モノクロ"],
  ];
  const cvdBtns = new Map<CvdMode, HTMLButtonElement>();
  for (const [mode, enLabel, jaLabel] of cvdModes) {
    const btn = el(
      "button",
      t(enLabel, jaLabel),
      "k-button k-button--variant-secondary k-button--size-sm hover:underline focus-visible:outline-2 disabled:border-dashed",
    );
    btn.type = "button";
    btn.dataset.cvdMode = mode;
    btn.setAttribute("aria-pressed", String(mode === cvdMode));
    btn.onclick = () => {
      cvdMode = mode;
      for (const [m, b] of cvdBtns) b.setAttribute("aria-pressed", String(m === mode));
      palette();
      updateContrastLab();
    };
    cvdBtns.set(mode, btn);
    cvdControls.append(btn);
  }

  function palette() {
    const p = generateStudioPalette(hex.value);
    const preview = byId("palette-preview"),
      liveApp = byId("palette-live-app"),
      matrix = byId("palette-matrix");
    preview.replaceChildren();
    liveApp.replaceChildren();
    matrix.replaceChildren();
    sharePalette.disabled = !p.ok;
    copyPaletteCss.disabled = !p.ok;
    if (!p.ok) {
      lastPaletteThemeCss = "";
      byId("palette-status").textContent = t("Enter a valid color.", "色を正しく入力してください。");
      byId("palette-files").replaceChildren();
      return;
    }
    lastPaletteThemeCss = p.outputs.themeCss;
    color.value = p.brandHex;
    const sim = (c: string) => simulateCvdHex(c, cvdMode);
    const simRatio = (fg: string, bg: string) =>
      Math.round(contrastRatio(parseCssColor(fg).rgba, parseCssColor(bg).rgba) * 100) / 100;
    const minSimRatio =
      cvdMode === "none"
        ? p.minRatio
        : Math.min(
            ...p.checks.map((c) =>
              simRatio(sim(p.inks[c.ink]![c.theme]!), sim(p.surfaces[c.surface]![c.theme]!)),
            ),
          );
    byId("palette-status").textContent =
      cvdMode === "none"
        ? `${p.allPassed ? "AA ✓" : "AA ×"} · ${p.minRatio}:1 ${t("minimum", "最低比")}`
        : `${minSimRatio >= 4.5 ? "AA ✓" : "AA ×"} · ${minSimRatio}:1 ${t(`under ${cvdMode}`, `${cvdMode} 視認時`)}`;
    preview.className = "studio-split";
    for (const theme of ["light", "dark"] as const) {
      const block = el("section", "", "palette-canvas");
      block.dataset.paletteTheme = theme;
      block.dataset.cvdMode = cvdMode;
      const card = el("div", "", "palette-card stack stack-tight");
      const actions = el("div", "", "tool-row");
      const ratioLabel = (surface: string, ink: string) => {
        const bg = sim(p.surfaces[surface]![theme]!);
        const fg = sim(p.inks[ink]![theme]!);
        const ratio =
          cvdMode === "none"
            ? p.checks.find((c) => c.theme === theme && c.surface === surface && c.ink === ink)!.ratio
            : simRatio(fg, bg);
        const lc = apcaLc(fg, bg);
        const grade = ratio >= 7 ? "AAA" : ratio >= 4.5 ? "AA" : "×";
        return `Lc ${lc} · ${ratio.toFixed(2)}:1 · ${grade}`;
      };
      const pair = <K extends keyof HTMLElementTagNameMap>(tag: K, label: string, surface: string, ink: string, cls = "") => {
        const node = el(tag, label + " · " + ratioLabel(surface, ink), cls);
        node.style.backgroundColor = sim(p.surfaces[surface]![theme]!);
        node.style.color = sim(p.inks[ink]![theme]!);
        return node;
      };
      const border = sim(p.borders.default![theme]!);
      block.style.backgroundColor = sim(p.surfaces.canvas![theme]!);
      block.style.borderColor = card.style.borderColor = border;
      card.style.backgroundColor = sim(p.surfaces.card![theme]!);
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
    const appHead = el("div", "", "card-head");
    const appToggle = el(
      "button",
      liveAppTheme === "dark" ? t("Switch to Light app", "ライトアプリへ切替") : t("Switch to Dark app", "ダークアプリへ切替"),
      "k-button k-button--variant-secondary k-button--size-sm hover:underline focus-visible:outline-2 disabled:border-dashed",
    );
    appToggle.type = "button";
    appToggle.id = "palette-app-theme";
    appToggle.setAttribute("aria-pressed", String(liveAppTheme === "dark"));
    const appFrame = document.createElement("iframe");
    appFrame.id = "palette-app-frame";
    appFrame.className = "palette-app-frame";
    appFrame.setAttribute("sandbox", "");
    appFrame.title = t("Live mini-app with brand palette", "生成配色を適用したアプリプレビュー");
    const renderMiniApp = () => {
      appFrame.dataset.theme = liveAppTheme;
      appFrame.srcdoc = paletteMiniAppPreview(
        {
          canvas: sim(p.surfaces.canvas![liveAppTheme]!),
          card: sim(p.surfaces.card![liveAppTheme]!),
          accent: sim(p.surfaces.accent![liveAppTheme]!),
          inkPrimary: sim(p.inks.primary![liveAppTheme]!),
          inkSecondary: sim(p.inks.secondary![liveAppTheme]!),
          inkOnAccent: sim(p.inks["on-accent"]![liveAppTheme]!),
          border: sim(p.borders.default![liveAppTheme]!),
        },
        lang,
      );
    };
    appToggle.onclick = () => {
      liveAppTheme = liveAppTheme === "dark" ? "light" : "dark";
      appToggle.setAttribute("aria-pressed", String(liveAppTheme === "dark"));
      appToggle.textContent =
        liveAppTheme === "dark" ? t("Switch to Light app", "ライトアプリへ切替") : t("Switch to Dark app", "ダークアプリへ切替");
      renderMiniApp();
    };
    renderMiniApp();
    appHead.append(el("h3", t("Live App Preview", "実アプリプレビュー")), appToggle);
    liveApp.append(appHead, appFrame);
    const details = el("details"),
      table = el("table");
    details.append(el("summary", t("Contrast matrix (WCAG + APCA)", "コントラスト一覧（WCAG + APCA）")), table);
    const head = table.createTHead().insertRow();
    for (const name of [t("Pair", "配色"), "WCAG 2.1", "APCA Lc", "Grade"]) head.append(el("th", name));
    const body = table.createTBody();
    for (const c of p.checks) {
      const bg = sim(p.surfaces[c.surface]![c.theme]!);
      const fg = sim(p.inks[c.ink]![c.theme]!);
      const ratio = cvdMode === "none" ? c.ratio : simRatio(fg, bg);
      const lc = apcaLc(fg, bg);
      const tr = body.insertRow();
      tr.insertCell().textContent = `${c.theme} · ${c.surface} / ${c.ink}`;
      tr.insertCell().textContent = ratio + ":1";
      tr.insertCell().textContent = `Lc ${lc}`;
      tr.insertCell().append(el("span", ratio >= 7 ? "AAA" : ratio >= 4.5 ? "AA" : "×", "k-badge"));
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

  // Interactive OKLCH Contrast Pair Solver inside Palette Studio (starts AA-passing; includes failing-pair demo button)
  const contrastLab = byId("contrast-lab");
  let pairFg = "#006a56";
  let pairBg = "#ffffff";
  const fgColorInput = document.createElement("input");
  fgColorInput.type = "color";
  fgColorInput.id = "pair-fg-color";
  fgColorInput.className = "k-input focus-visible:outline-2 disabled:border-dashed invalid:border-border-danger";
  fgColorInput.value = pairFg;
  const fgHexInput = document.createElement("input");
  fgHexInput.id = "pair-fg-hex";
  fgHexInput.className = fgColorInput.className;
  fgHexInput.size = 9;
  fgHexInput.maxLength = 7;
  fgHexInput.value = pairFg;
  const bgColorInput = document.createElement("input");
  bgColorInput.type = "color";
  bgColorInput.id = "pair-bg-color";
  bgColorInput.className = fgColorInput.className;
  bgColorInput.value = pairBg;
  const bgHexInput = document.createElement("input");
  bgHexInput.id = "pair-bg-hex";
  bgHexInput.className = fgColorInput.className;
  bgHexInput.size = 9;
  bgHexInput.maxLength = 7;
  bgHexInput.value = pairBg;
  const pairSample = el("p", t("Sample UI copy on custom surface", "任意配色のコントラスト実測サンプル"), "palette-card");
  const pairStatus = el("output", "", "k-badge");
  pairStatus.id = "pair-status";
  pairStatus.setAttribute("aria-live", "polite");
  const failSampleBtn = el(
    "button",
    t("Try failing pair", "不合格の例を試す"),
    "k-button k-button--variant-secondary k-button--size-sm hover:underline focus-visible:outline-2 disabled:border-dashed",
  );
  failSampleBtn.type = "button";
  failSampleBtn.id = "pair-fail-sample";
  const solveBtn = el(
    "button",
    t("Auto-Fix to AA (OKLCH)", "OKLCH で AA 自動補正"),
    "k-button k-button--variant-primary k-button--size-sm hover:underline focus-visible:outline-2 disabled:border-dashed",
  );
  solveBtn.type = "button";
  solveBtn.id = "pair-autofix";
  const fgLabel = el("label", t("Text", "文字色"));
  fgLabel.setAttribute("for", fgHexInput.id);
  const bgLabel = el("label", t("Background", "背景色"));
  bgLabel.setAttribute("for", bgHexInput.id);
  const fgColorLabel = el("label", t("Text picker", "文字色選択"));
  fgColorLabel.setAttribute("for", fgColorInput.id);
  const bgColorLabel = el("label", t("Background picker", "背景色選択"));
  bgColorLabel.setAttribute("for", bgColorInput.id);
  const pairControls = el("div", "", "tool-row");
  pairControls.append(fgColorLabel, fgColorInput, fgLabel, fgHexInput, bgColorLabel, bgColorInput, bgLabel, bgHexInput, failSampleBtn, solveBtn);
  contrastLab.append(
    el("h3", t("OKLCH Contrast Pair Solver", "OKLCH コントラスト自動補正")),
    pairControls,
    pairStatus,
    pairSample,
  );
  let lastSolvedHex = pairFg;
  function updateContrastLab() {
    const res = solvePairContrastHex(fgHexInput.value, bgHexInput.value, 4.5);
    if (!res.ok) {
      pairStatus.className = "k-badge k-badge--tone-danger";
      pairStatus.textContent = t("Enter valid hex colors.", "有効な色コードを入力してください。");
      solveBtn.disabled = true;
      return;
    }
    fgColorInput.value = res.fgHex;
    bgColorInput.value = res.bgHex;
    lastSolvedHex = res.solvedHex;
    const simFg = simulateCvdHex(res.fgHex, cvdMode);
    const simBg = simulateCvdHex(res.bgHex, cvdMode);
    pairSample.style.color = simFg;
    pairSample.style.backgroundColor = simBg;
    pairStatus.className = "k-badge k-badge--tone-" + (res.aa ? "success" : "danger");
    pairStatus.textContent = res.aa
      ? `${res.aaa ? "AAA ✓" : "AA ✓"} · ${res.ratio}:1 · Lc ${res.lc}`
      : `FAIL × · ${res.ratio}:1 · Lc ${res.lc} → ${res.solvedHex} (${res.solvedRatio}:1)`;
    solveBtn.disabled = res.aa;
  }
  failSampleBtn.onclick = () => {
    fgHexInput.value = "#8e9a96";
    bgHexInput.value = "#ffffff";
    updateContrastLab();
  };
  fgHexInput.oninput = bgHexInput.oninput = updateContrastLab;
  fgColorInput.oninput = () => {
    fgHexInput.value = fgColorInput.value;
    updateContrastLab();
  };
  bgColorInput.oninput = () => {
    bgHexInput.value = bgColorInput.value;
    updateContrastLab();
  };
  solveBtn.onclick = () => {
    fgHexInput.value = lastSolvedHex;
    updateContrastLab();
  };
  updateContrastLab();

  const shareConvert = byId<HTMLButtonElement>("share-convert");
  bindCopy(shareConvert, () => {
    const encoded = encodeShareState({ tab: "convert", tokens: tokens.value });
    if (!encoded) {
      byId("convert-status").textContent = t(
        "Tokens exceed the share link limit.",
        "トークンが共有 URL の上限を超えています。",
      );
      return "";
    }
    history.replaceState(null, "", "#s=" + encoded);
    return location.href;
  });

  function convert() {
    const result = convertDesignTokens(
      tokens.value,
      format.value as Parameters<typeof convertDesignTokens>[1],
    );
    const swatchRoot = byId("convert-swatches");
    const alertsRoot = byId("convert-alerts");
    shareConvert.disabled = !result.ok;
    byId("convert-status").textContent = result.ok
      ? `${result.detectedFormat.toUpperCase()} · ${result.tokenCount} ${t("tokens", "トークン")} · AA ${result.contrast.passed}/${result.contrast.pairsChecked}`
      : result.error;
    if (result.ok) {
      showFiles("convert-files", result.outputs);
      if (result.contrast.failingPairs.length) {
        const alertRow = el("div", "", "tool-row");
        alertRow.append(
          el(
            "span",
            t(
              `AA fails: ${result.contrast.failingPairs.length} pair(s)`,
              `AA 未達: ${result.contrast.failingPairs.length} 組`,
            ),
            "k-badge k-badge--tone-danger",
          ),
          ...result.contrast.failingPairs.slice(0, 6).map((fp) =>
            el("code", `${fp.theme} ${fp.surface}/${fp.ink} (${fp.ratio.toFixed(2)}:1)`),
          ),
        );
        alertsRoot.replaceChildren(alertRow);
      } else {
        alertsRoot.replaceChildren();
      }
      swatchRoot.replaceChildren(
        ...result.swatches.slice(0, 24).map((sw) => {
          const chip = el("span", "", "swatch-chip");
          const dot = el("span", "", "swatch-dot");
          dot.style.backgroundColor = sw.hex;
          dot.setAttribute("aria-hidden", "true");
          chip.append(dot, el("code", `${sw.name} (${sw.theme})`), el("span", sw.hex, "mono-meta"));
          return chip;
        }),
      );
    } else {
      byId("convert-files").replaceChildren();
      alertsRoot.replaceChildren();
      swatchRoot.replaceChildren();
    }
  }
  for (const key of ["cssVars", "dtcgJson", "figmaJson"] as const)
    byId(key).onclick = () => {
      tokens.value = samples[key];
      format.value = "auto";
      convert();
    };
  tokens.oninput = format.onchange = convert;

  const tabNames = studioTabs;
  const tabButtons = tabNames.map((_, i) => byId("studio-tab-" + i));
  const currentTab = () => tabButtons.findIndex(b => b.getAttribute("aria-selected") === "true");
  const selectTab = (name: string) => {
    const i = tabNames.findIndex(tab => tab === name);
    if (i >= 0 && i !== currentTab()) tabButtons[i]!.click();
  };
  const draft = (): StudioDraft => ({
    tab: tabNames[currentTab()] ?? "check", code: snippet.value, tokens: tokens.value, brand: hex.value,
    format: format.value, sample: scenarioSelect.value, url: urlInput.value,
    mobile: previewMobile, dark: previewTheme === "dark", focusOrder: previewXray,
  });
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
    selectTab(state?.tab ?? hash.get("tab") ?? "check");
  }
  snippet.value = samples.brokenModal;
  hex.value = samples.palette[0].hex;
  tokens.value = samples.cssVars;
  const initialDraft = JSON.stringify(draft());
  let handoff: StudioDraft | undefined;
  try { handoff = takeStudioHandoff(sessionStorage, location.pathname); } catch { /* No usable session storage. */ }
  if (handoff) {
    snippet.value = handoff.code;
    tokens.value = handoff.tokens;
    hex.value = handoff.brand;
    urlInput.value = handoff.url;
    if (Array.from(format.options).some(option => option.value === handoff.format)) format.value = handoff.format;
    if (Array.from(scenarioSelect.options).some(option => option.value === handoff.sample)) scenarioSelect.value = handoff.sample;
    previewMobile = handoff.mobile;
    previewTheme = handoff.dark ? "dark" : "light";
    previewXray = handoff.focusOrder;
    previewMobileBtn.setAttribute("aria-pressed", String(previewMobile));
    previewDarkBtn.setAttribute("aria-pressed", String(handoff.dark));
    previewXrayBtn.setAttribute("aria-pressed", String(previewXray));
    previewFrame.dataset.xray = String(previewXray);
    selectTab(handoff.tab);
    history.replaceState(null, "", "#tab=" + handoff.tab);
  }
  check();
  palette();
  convert();
  if (!handoff) restore();
  const languageLink = document.querySelector<HTMLAnchorElement>(".site-header .header-tools a[hreflang]")!;
  const languageStatus = byId("studio-language-status");
  languageLink.addEventListener("click", event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const state = draft();
    if (JSON.stringify(state) === initialDraft) return;
    try {
      saveStudioHandoff(sessionStorage, languageLink.pathname, state);
    } catch {
      event.preventDefault();
      languageStatus.hidden = false;
      languageStatus.textContent = t("Could not keep this draft. Open the other language in a new tab to keep this one.",
        "入力を引き継げません。入力を残すには、別の言語を新しいタブで開いてください。");
    }
  });
  window.addEventListener("hashchange", restore);
  new MutationObserver(() => {
    const i = currentTab();
    // An iframe hidden mid-check has no measurable viewport. Cancel that
    // request and restart on return, even at the original dimensions.
    if (i !== 0 && liveAuditState === "pending") markAuditPending();
    if (i === 0 && (!activeAuditId || !auditMatchesPreview())) runLiveAudit();
    if (i !== 1) cancelImport();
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
  snippets.append(consoleActions);
  let consoleScript = "";
  const consoleOption = el("option", t(
    "Standalone DevTools Console Live HUD (works on localhost & auth)",
    "開発者コンソール用の単体 HUD（localhost・ログイン画面対応）",
  ));
  consoleOption.value = "console";
  consoleOption.disabled = true;

  // Zero-Billing "Audit Any URL" Instant Launchpad (100% browser-local; POSIX-quoted CLI/CI + optional CORS sandbox preview)
  const urlRunBtn = byId<HTMLButtonElement>("audit-url-run");
  const copyAuditCommand = byId<HTMLButtonElement>("copy-audit-command");
  const urlStatus = byId("audit-url-status");
  const importStatus = byId("audit-import-status");
  const urlFilesRoot = byId("url-launchpad-files");
  const posixQuote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
  let cliCommand = "";
  let importRequest: AbortController | undefined;
  bindCopy(copyAuditCommand, () => cliCommand);

  function parseAuditHttpUrl(raw: string): URL | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      const u = new URL(trimmed);
      if (u.protocol !== "http:" && u.protocol !== "https:") return null;
      return u;
    } catch {
      return null;
    }
  }

  function renderUrlLaunchpadCommands(parsed: URL | null) {
    copyAuditCommand.disabled = !parsed;
    urlRunBtn.disabled = !parsed || !canImport(parsed) || !!importRequest;
    importStatus.textContent = parsed && !canImport(parsed)
      ? t("Use the CLI for HTTP URLs on this HTTPS page, including localhost.", "この HTTPS ページから HTTP の URL（localhost を含む）を検査するには CLI を使ってください。")
      : "";
    if (!parsed) {
      cliCommand = "";
      urlStatus.textContent = t(
        "Enter a valid http:// or https:// URL.",
        "有効な http:// または https:// の URL を入力してください。",
      );
      urlFilesRoot.replaceChildren();
      return;
    }
    const safeShellUrl = posixQuote(parsed.href);
    const isLocalTarget = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
    cliCommand = isLocalTarget
      ? `npx -y -p @sakimyto/kiku -p playwright-core kiku verify ${safeShellUrl} --cmd "npm run dev" --crawl --budget 4000 --screenshots-dir .kiku/shots --report-html kiku-audit.html`
      : `npx -y -p @sakimyto/kiku -p playwright-core kiku verify ${safeShellUrl} --crawl --budget 4000 --screenshots-dir .kiku/shots --report-html kiku-audit.html`;
    const outputs: Record<string, readonly [string, string, string]> = {
      cli: [
        t("1-Command Crawl + Visual Evidence HTML Report (WCAG 2.2 / EAA / JIS)", "1コマンド自動巡回＋証跡画像入り適合 HTML レポート（WCAG 2.2 / EAA / JIS）"),
        "kiku-verify.sh",
        cliCommand,
      ],
      gha: [
        t("GitHub Actions PR Gate (.github/workflows/kiku.yml)", "GitHub Actions PR 自動検査 (.github/workflows/kiku.yml)"),
        "kiku.yml",
        `name: kiku UI State Oracle\non: [pull_request]\njobs:\n  verify:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - run: npx -y playwright-core install --with-deps chromium\n      - run: npx -y -p @sakimyto/kiku -p playwright-core kiku verify ${safeShellUrl} --format sarif > kiku-results.sarif\n`,
      ],
    };

    const sel = el("select", "", "k-input");
    sel.setAttribute("aria-label", t("Launchpad output", "診断コマンド形式"));
    for (const [k, [titleLabel]] of Object.entries(outputs)) {
      const opt = el("option", titleLabel);
      opt.value = k;
      sel.append(opt);
    }
    sel.append(consoleOption);
    const prev = urlFilesRoot.dataset.selected;
    if (prev && (outputs[prev] || (prev === "console" && !consoleOption.disabled))) sel.value = prev;
    const current = () => sel.value === "console"
      ? ["", "kiku-console-hud.js", consoleScript] as const
      : outputs[sel.value]!;
    const pre = codeBlock(current()[2]);
    const actions = fileActions(() => current()[1], () => current()[2]);
    const copyOutput = actions.querySelector("button")!;
    copyOutput.hidden = sel.value === "cli";
    sel.onchange = () => {
      urlFilesRoot.dataset.selected = sel.value;
      pre.textContent = current()[2];
      copyOutput.hidden = sel.value === "cli";
    };
    urlFilesRoot.replaceChildren(sel, pre, actions);
  }

  function canImport(parsed: URL) {
    return location.protocol !== "https:" || parsed.protocol === "https:";
  }
  function cancelImport() {
    if (!importRequest) return;
    importRequest.abort();
    importRequest = undefined;
    const parsed = parseAuditHttpUrl(urlInput.value);
    urlRunBtn.disabled = !parsed || !canImport(parsed);
    importStatus.textContent = "";
  }
  renderUrlLaunchpadCommands(parseAuditHttpUrl(urlInput.value));
  urlInput.oninput = () => {
    cancelImport();
    clearCopyFeedback(copyAuditCommand);
    urlStatus.textContent = "";
    renderUrlLaunchpadCommands(parseAuditHttpUrl(urlInput.value));
  };

  urlRunBtn.onclick = async () => {
    const parsed = parseAuditHttpUrl(urlInput.value);
    if (!parsed || !canImport(parsed) || importRequest) return;
    importStatus.textContent = t("Reading HTML in this browser…", "このブラウザで HTML を読み込み中…");
    const ctrl = new AbortController();
    importRequest = ctrl;
    urlRunBtn.disabled = true;
    const timer = setTimeout(() => ctrl.abort(), 4000);
    try {
      const res = await fetch(parsed.href, {
        mode: "cors",
        credentials: "omit",
        signal: ctrl.signal,
      });
      const ct = res.headers.get("content-type") || "";
      if (!res.ok || (!ct.includes("text/html") && !ct.includes("application/xhtml"))) {
        throw new Error("non-html");
      }
      const htmlText = await res.text();
      if (importRequest !== ctrl || currentTab() !== 1) return;
      if (htmlText.length > 100_000) {
        importStatus.textContent = t(
          "Page HTML exceeds the 100 KB sandbox limit. Run the CLI command instead.",
          "HTML が 100 KB を超えています。代わりに CLI コマンドを実行してください。",
        );
        return;
      }
      undoStack.push(snippet.value);
      undoBtn.hidden = false;
      snippet.value = htmlText;
      check();
      tabButtons[0]!.click();
      snippet.focus();
      fileStatus.textContent = t(`Imported HTML from ${parsed.host}. Undo restores your previous code.`,
        `${parsed.host} の HTML を読み込みました。「元に戻す」で読み込み前のコードに戻れます。`);
      importStatus.textContent = "";
    } catch {
      if (importRequest === ctrl && currentTab() === 1) importStatus.textContent = t(
        "This browser could not read the HTML directly. Run the CLI command instead. No server proxy is used.",
        "ブラウザから HTML を直接取得できませんでした。代わりに CLI を実行してください。サーバー中継は使いません。",
      );
    } finally {
      clearTimeout(timer);
      if (importRequest === ctrl) {
        importRequest = undefined;
        urlRunBtn.disabled = false;
        if (currentTab() !== 1) importStatus.textContent = "";
      }
    }
  };
  void fetch("/kiku-auditor.bookmarklet.txt")
    .then(async (response) => {
      if (!response.ok) throw Error();
      const url = (await response.text()).trim();
      const scheme = "javascript:";
      if (!url.startsWith(scheme)) throw Error();
      const standalone = decodeURIComponent(url.slice(scheme.length));
      if (!standalone.trim()) throw Error();
      consoleScript = standalone;
      consoleOption.disabled = false;
      byId<HTMLAnchorElement>("live-bookmarklet").href = url;
      const clip = control(t("Copy standalone script", "単体で動くスクリプトをコピー"), () => {});
      bindCopy(clip, () => standalone);
      consoleActions.append(clip);
    })
    .catch(() =>
      snippets.append(
        el(
          "p",
          t(
            "Bookmarklet and console script unavailable. Reload this page or use the CLI.",
            "ブックマークレットとコンソール用スクリプトを取得できません。ページを再読み込みするか、CLI を使ってください。",
          ),
        ),
      ),
    );
});
