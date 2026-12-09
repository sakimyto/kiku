import { card } from "../design-system/patterns.ts";
import { BUG_MUSEUM, studioSpecimenFor } from "./bug-museum-data.ts";
import { exhibitHash } from "./catalog-links.ts";
import { routePath } from "./routes.ts";
import { encodeShareState } from "./studio-engine.ts";
import { generateSetupKit, type SetupStack, type SetupTool } from "./setup-generator.ts";
import { bindCopy, byId, choices, codeBlock, el, fileActions, lang, replacePreview, t } from "./service-ui.ts";

document.addEventListener("DOMContentLoaded", () => {
  const exhibitForHash = (hash: string) => BUG_MUSEUM.find(item => exhibitHash(item.id) === hash);
  let exhibit = exhibitForHash(location.hash) ?? BUG_MUSEUM[0]!;
  let fixed = false;
  let activeCategory = "all";
  const explored = new Set<string>([exhibit.id]);
  const studio = byId<HTMLAnchorElement>("lab-studio");
  const filterBar = byId("lab-filters");
  const search = byId<HTMLInputElement>("lab-search");
  const root = byId("exhibits");
  const empty = byId("lab-empty");
  const viewer = byId("lab-case");
  const related = byId("lab-related");

  function filteredExhibits() {
    const words = search.value.trim().normalize("NFKC").toLowerCase().split(/\s+/);
    return BUG_MUSEUM.filter(item => {
      const text = [item.title[lang], item.shortLabel[lang], item.code, item.whyMissed[lang]].join(" ").normalize("NFKC").toLowerCase();
      return (activeCategory === "all" || item.category === activeCategory) && words.every(word => text.includes(word));
    });
  }

  function selectExhibit(item: typeof exhibit) {
    exhibit = item;
    fixed = false;
    if (location.hash !== exhibitHash(item.id)) history.pushState(null, "", exhibitHash(item.id));
    renderExhibitButtons();
    display();
  }

  function renderExhibitButtons(replaceFilteredHash = false) {
    const list = filteredExhibits();
    empty.hidden = list.length !== 0;
    viewer.hidden = list.length === 0;
    prevBtn.disabled = nextBtn.disabled = list.length < 2;
    const first = list[0];
    if (first && !list.some((e) => e.id === exhibit.id)) {
      exhibit = first;
      fixed = false;
      if (replaceFilteredHash) history.replaceState(null, "", exhibitHash(exhibit.id));
    }
    root.replaceChildren();
    for (const item of list) {
      const btn = el(
        "button",
        item.shortLabel[lang],
        "k-button k-button--variant-ghost k-button--size-md hover:underline focus-visible:outline-2 disabled:border-dashed",
      );
      btn.type = "button";
      btn.dataset.key = item.id;
      btn.setAttribute("aria-pressed", String(item.id === exhibit.id));
      btn.onclick = () => {
        selectExhibit(item);
        const title = byId("exhibit-title");
        viewer.scrollIntoView({ block: "start" });
        title.focus({ preventScroll: true });
      };
      root.append(btn);
    }
  }

  function stepExhibit(delta: number) {
    const list = filteredExhibits();
    if (!list.length) return;
    const idx = list.findIndex((e) => e.id === exhibit.id);
    const nextIdx = (idx + delta + list.length) % list.length;
    selectExhibit(list[nextIdx]!);
  }

  const exploredBadge = el("span", "", "k-badge k-badge--tone-info");
  const categories = ["all", ...new Set(BUG_MUSEUM.map((e) => e.category))];
  const catLabels: Record<string, readonly [string, string]> = {
    all: ["All", "すべて"],
    static: ["Static", "静的検査"],
    runtime: ["Runtime", "実行時"],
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
      renderExhibitButtons(true);
      display();
    };
    catButtons.set(cat, btn);
    byId("lab-categories").append(btn);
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
    if (viewer.hidden) return;
    explored.add(exhibit.id);
    exploredBadge.textContent = t(
      `${explored.size} / ${BUG_MUSEUM.length} explored`,
      `${explored.size} / ${BUG_MUSEUM.length} 件確認済み`,
    );
    byId("exhibit-title").textContent = exhibit.title[lang];
    byId("exhibit-code").textContent = exhibit.category + " · " + exhibit.code;
    byId("exhibit-code").className = "mono-meta";
    byId("why").textContent = exhibit.whyMissed[lang];
    byId("broken").setAttribute("aria-pressed", String(!fixed));
    byId("fixed").setAttribute("aria-pressed", String(fixed));
    replacePreview(byId<HTMLIFrameElement>("lab-preview-frame"), fixed ? exhibit.fixedDoc : exhibit.brokenDoc);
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
    const notes = document.querySelector<HTMLTemplateElement>(`template[data-related-case="${exhibit.id}"]`);
    related.replaceChildren();
    if (notes) related.append(notes.content.cloneNode(true));
    related.hidden = !notes;
  }
  search.addEventListener("input", () => {
    renderExhibitButtons(true);
    display();
  });
  window.addEventListener("hashchange", ({ newURL }) => {
    if (newURL !== location.href) return;
    const hash = new URL(newURL).hash;
    const selected = exhibitForHash(hash);
    if (!selected && hash) return;
    exhibit = selected ?? BUG_MUSEUM[0]!;
    search.value = "";
    activeCategory = "all";
    for (const [key, btn] of catButtons) btn.setAttribute("aria-pressed", String(key === "all"));
    fixed = false;
    renderExhibitButtons();
    display();
  });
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
