import { BUG_MUSEUM } from "./bug-museum-data.ts";
import { generateSetupKit, type SetupStack, type SetupTool } from "./setup-generator.ts";
import { bindCopy, byId, choices, codeBlock, el, fileActions, lang, t } from "./service-ui.ts";

document.addEventListener("DOMContentLoaded", () => {
  let exhibit = BUG_MUSEUM[0]!;
  let fixed = false;
  function display() {
    byId("exhibit-title").textContent = exhibit.title[lang];
    byId("exhibit-code").textContent = exhibit.category + " · " + exhibit.code;
    byId("exhibit-code").className = "k-badge";
    byId("why").textContent = exhibit.whyMissed[lang];
    byId("broken").setAttribute("aria-pressed", String(!fixed));
    byId("fixed").setAttribute("aria-pressed", String(fixed));
    byId<HTMLIFrameElement>("lab-preview-frame").srcdoc = fixed ? exhibit.fixedDoc : exhibit.brokenDoc;
    byId("metric").textContent = (fixed ? exhibit.measuredAfter : exhibit.measuredBefore)[lang];
    byId("metric").className = "k-badge k-badge--tone-" + (fixed ? "success" : "danger");
    byId("diff").replaceChildren(
      el("h3", t("Before / After", "変更差分")),
      codeBlock("− " + exhibit.diffBefore + "\n+ " + exhibit.diffAfter),
    );
  }
  choices(
    "exhibits",
    BUG_MUSEUM.map((e) => [e.id, String(e.number).padStart(2, "0")]),
    (id) => {
      exhibit = BUG_MUSEUM.find((e) => e.id === id)!;
      fixed = false;
      display();
    },
  );
  for (const [i, b] of Array.from(byId("exhibits").children).entries())
    b.setAttribute("aria-label", b.textContent + " · " + BUG_MUSEUM[i]!.title[lang]);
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
  function setup() {
    const kit = generateSetupKit({ stack, tool, lang });
    byId("setup-summary").textContent = kit.summary;
    byId("setup-files").replaceChildren(
      ...kit.files.map((file) => {
        const card = el("article", "", "setup-file stack stack-tight");
        card.append(
          el("h3", file.filename),
          el("p", file.note, "prose"),
          codeBlock(file.content),
          fileActions(
            () => file.filename,
            () => file.content,
          ),
        );
        return card;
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
