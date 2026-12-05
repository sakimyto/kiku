import { card } from "../design-system/patterns.ts";
import { BUG_MUSEUM, studioSpecimenFor } from "./bug-museum-data.ts";
import { routePath } from "./routes.ts";
import { encodeShareState } from "./studio-engine.ts";
import { generateSetupKit, type SetupStack, type SetupTool } from "./setup-generator.ts";
import { bindCopy, byId, choices, codeBlock, el, fileActions, lang, t } from "./service-ui.ts";

document.addEventListener("DOMContentLoaded", () => {
  let exhibit = BUG_MUSEUM[0]!;
  let fixed = false;
  let activeCategory = "all";
  const explored = new Set<string>([exhibit.id]);
  const studio = byId<HTMLAnchorElement>("lab-studio");
  const filterBar = byId("lab-filters");

  function filteredExhibits() {
    return activeCategory === "all"
      ? BUG_MUSEUM
      : BUG_MUSEUM.filter((e) => e.category === activeCategory);
  }

  function renderExhibitButtons() {
    const list = filteredExhibits();
    if (!list.some((e) => e.id === exhibit.id)) {
      exhibit = list[0] ?? BUG_MUSEUM[0]!;
      fixed = false;
    }
    const root = byId("exhibits");
    root.className = "tool-row";
    root.replaceChildren();
    for (const item of list) {
      const btn = el(
        "button",
        item.shortLabel[lang],
        "k-button k-button--variant-secondary k-button--size-md hover:underline focus-visible:outline-2 disabled:border-dashed",
      );
      btn.type = "button";
      btn.dataset.key = item.id;
      btn.setAttribute("aria-pressed", String(item.id === exhibit.id));
      btn.onclick = () => {
        exhibit = item;
        fixed = false;
        explored.add(item.id);
        for (const child of Array.from(root.children)) {
          child.setAttribute("aria-pressed", String((child as HTMLElement).dataset.key === item.id));
        }
        display();
      };
      root.append(btn);
    }
  }

  function stepExhibit(delta: number) {
    const list = filteredExhibits();
    if (!list.length) return;
    const idx = list.findIndex((e) => e.id === exhibit.id);
    const nextIdx = (idx + delta + list.length) % list.length;
    exhibit = list[nextIdx]!;
    fixed = false;
    explored.add(exhibit.id);
    renderExhibitButtons();
    display();
  }

  const exploredBadge = el("span", "", "k-badge k-badge--tone-info");
  const categories = ["all", ...new Set(BUG_MUSEUM.map((e) => e.category))];
  const catLabels: Record<string, readonly [string, string]> = {
    all: [`All (${BUG_MUSEUM.length})`, `すべて (${BUG_MUSEUM.length})`],
    static: ["Static", "静的検査"],
    runtime: ["Runtime", "実行時"],
    a11y: ["A11y", "アクセシビリティ"],
    layout: ["Layout", "レイアウト"],
    aria: ["WAI-ARIA", "WAI-ARIA"],
  };
  const catButtons = new Map<string, HTMLButtonElement>();
  for (const cat of categories) {
    const count = cat === "all" ? BUG_MUSEUM.length : BUG_MUSEUM.filter((e) => e.category === cat).length;
    const labelPair = catLabels[cat];
    const text =
      cat === "all"
        ? t(labelPair![0], labelPair![1])
        : `${labelPair ? t(labelPair[0], labelPair[1]) : cat} (${count})`;
    const btn = el(
      "button",
      text,
      "k-button k-button--variant-secondary k-button--size-sm hover:underline focus-visible:outline-2 disabled:border-dashed",
    );
    btn.type = "button";
    btn.dataset.labCategory = cat;
    btn.setAttribute("aria-pressed", String(cat === activeCategory));
    btn.onclick = () => {
      activeCategory = cat;
      for (const [k, b] of catButtons) b.setAttribute("aria-pressed", String(k === cat));
      renderExhibitButtons();
      display();
    };
    catButtons.set(cat, btn);
    filterBar.append(btn);
  }
  const prevBtn = el(
    "button",
    t("← Prev", "← 前へ"),
    "k-button k-button--variant-secondary k-button--size-sm hover:underline focus-visible:outline-2 disabled:border-dashed",
  );
  prevBtn.type = "button";
  prevBtn.id = "lab-prev";
  prevBtn.onclick = () => stepExhibit(-1);
  const nextBtn = el(
    "button",
    t("Next →", "次へ →"),
    "k-button k-button--variant-secondary k-button--size-sm hover:underline focus-visible:outline-2 disabled:border-dashed",
  );
  nextBtn.type = "button";
  nextBtn.id = "lab-next";
  nextBtn.onclick = () => stepExhibit(1);
  filterBar.append(prevBtn, nextBtn, exploredBadge);

  function display() {
    explored.add(exhibit.id);
    exploredBadge.textContent = t(
      `${explored.size} / ${BUG_MUSEUM.length} explored`,
      `${explored.size} / ${BUG_MUSEUM.length} 件確認済み`,
    );
    byId("exhibit-title").textContent = exhibit.title[lang];
    byId("exhibit-code").textContent = exhibit.category + " · " + exhibit.code;
    byId("exhibit-code").className = "k-badge";
    byId("why").textContent = exhibit.whyMissed[lang];
    byId("broken").setAttribute("aria-pressed", String(!fixed));
    byId("fixed").setAttribute("aria-pressed", String(fixed));
    byId<HTMLIFrameElement>("lab-preview-frame").srcdoc = fixed ? exhibit.fixedDoc : exhibit.brokenDoc;
    byId("metric").textContent = (fixed ? exhibit.measuredAfter : exhibit.measuredBefore)[lang];
    byId("metric").className = "k-badge k-badge--tone-" + (fixed ? "success" : "danger");
    const specimen = studioSpecimenFor(exhibit);
    const encoded = specimen ? encodeShareState({ tab: "check", code: specimen }) : "";
    studio.hidden = !encoded;
    if (encoded) {
      studio.href = routePath("studio", lang) + "#s=" + encoded;
    } else {
      studio.removeAttribute("href");
    }
    byId("diff").replaceChildren(
      el("h3", t("Before / After", "変更差分")),
      codeBlock("− " + exhibit.diffBefore + "\n+ " + exhibit.diffAfter),
    );
  }
  renderExhibitButtons();
  byId("broken").onclick = () => {
    fixed = false;
    display();
  };
  byId("fixed").onclick = () => {
    fixed = true;
    display();
  };
  bindCopy(byId("lab-prompt"), () => exhibit.aiFixPrompt[lang]);
  display();

  let stack: SetupStack = "nextjs",
    tool: SetupTool = "claude-code";
  const setupCliMap: Readonly<Record<SetupTool, string>> = {
    "claude-code": "npx @sakimyto/kiku init --mcp --ai claude",
    codex: "npx @sakimyto/kiku init --mcp --ai agents",
    cursor: "npx @sakimyto/kiku init --mcp --ai cursor",
    "github-actions": "npx @sakimyto/kiku init --ci",
  };
  function setup() {
    const kit = generateSetupKit({ stack, tool, lang });
    byId("setup-summary").textContent = kit.summary;
    const cliCmd = setupCliMap[tool];
    const cliCode = el("code", cliCmd, "mono-meta");
    const copyCliBtn = el(
      "button",
      t("Copy 1-line CLI", "1行コマンドをコピー"),
      "k-button k-button--variant-secondary k-button--size-sm hover:underline focus-visible:outline-2 disabled:border-dashed",
    );
    copyCliBtn.type = "button";
    copyCliBtn.id = "setup-copy-cli";
    bindCopy(copyCliBtn, () => cliCmd);
    byId("setup-cli").replaceChildren(cliCode, copyCliBtn);
    byId("setup-files").replaceChildren(
      ...kit.files.map((file) => {
        const panel = el("article", "", card("default") + " setup-file");
        panel.append(
          el("h3", file.filename),
          el("p", file.note, "prose"),
          codeBlock(file.content),
          fileActions(
            () => file.filename,
            () => file.content,
          ),
        );
        return panel;
      }),
    );
  }
  choices<SetupStack>(
    "stacks",
    [
      ["nextjs", "Next.js"],
      ["vite", "Vite"],
      ["astro", "Astro"],
      ["vue-svelte", "Vue / Svelte"],
      ["html", "HTML"],
    ],
    (key) => {
      stack = key;
      setup();
    },
  );
  choices<SetupTool>(
    "tools",
    [
      ["claude-code", "Claude Code"],
      ["codex", "Codex"],
      ["cursor", "Cursor"],
      ["github-actions", "GitHub Actions"],
    ],
    (key) => {
      tool = key;
      setup();
    },
  );
  setup();
});
