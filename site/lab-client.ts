import { card } from "../design-system/patterns.ts";
import { BUG_MUSEUM } from "./bug-museum-data.ts";
import { routePath } from "./routes.ts";
import { encodeShareState } from "./studio-engine.ts";
import { generateSetupKit, type SetupStack, type SetupTool } from "./setup-generator.ts";
import { bindCopy, byId, choices, codeBlock, el, fileActions, lang, t } from "./service-ui.ts";

document.addEventListener("DOMContentLoaded", () => {
  let exhibit = BUG_MUSEUM[0]!;
  let fixed = false;
  const studio = byId<HTMLAnchorElement>("lab-studio");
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
    studio.hidden = exhibit.category !== "static";
    if (!studio.hidden) {
      studio.href = routePath("studio", lang) + "#s=" + encodeShareState({ tab: "check", code: exhibit.diffBefore });
    } else studio.removeAttribute("href");
    byId("diff").replaceChildren(
      el("h3", t("Before / After", "変更差分")),
      codeBlock("− " + exhibit.diffBefore + "\n+ " + exhibit.diffAfter),
    );
  }
  choices(
    "exhibits",
    BUG_MUSEUM.map((e) => [e.id, e.shortLabel[lang]]),
    (id) => {
      exhibit = BUG_MUSEUM.find((e) => e.id === id)!;
      fixed = false;
      display();
    },
  );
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
