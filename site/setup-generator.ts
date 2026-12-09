import { KIKU_PACKAGE_NAME, KIKU_VERSION, NPM_PUBLISHED, pendingNote } from "./install.ts";
export type SetupStack = "nextjs" | "vite" | "astro" | "vue-svelte" | "html";
export type SetupTool = "claude-code" | "codex" | "cursor" | "github-actions";

export interface SetupFile {
  id: string;
  filename: string;
  label: string;
  lang: string;
  content: string;
  note: string;
}

export interface SetupKit {
  summary: string;
  files: SetupFile[];
  badgeMarkdown: string;
  kikuContract: string;
}

interface StackConfig {
  name: string;
  target: string;
  port: number;
  start: string;
  role: string;
}

const stacks: Record<SetupStack, StackConfig> = {
  nextjs: { name: "Next.js", target: "app", port: 3000, start: "npm run dev -- --hostname 127.0.0.1 --port 3000", role: "pageShell" },
  vite: { name: "Vite", target: "src", port: 5173, start: "npm run dev -- --host 127.0.0.1 --port 5173 --strictPort", role: "appPanel" },
  astro: { name: "Astro", target: "src", port: 4321, start: "npm run dev -- --host 127.0.0.1 --port 4321", role: "articlePanel" },
  "vue-svelte": { name: "Vue / Svelte (Vite)", target: "src", port: 5173, start: "npm run dev -- --host 127.0.0.1 --port 5173 --strictPort", role: "viewPanel" },
  html: { name: "HTML", target: "index.html", port: 8000, start: "python3 -m http.server 8000 --bind 127.0.0.1", role: "contentPanel" },
};

const names: Record<SetupTool, string> = {
  "claude-code": "Claude Code", codex: "Codex", cursor: "Cursor", "github-actions": "GitHub Actions",
};

function workflow(stack: StackConfig, html: boolean) {
  const url = `http://127.0.0.1:${stack.port}`;
  const tag = `v${KIKU_VERSION}`;
  const bootstrap = (installApp = false) => NPM_PUBLISHED
    ? `      - uses: actions/checkout@v4${installApp ? "\n      - uses: actions/setup-node@v4\n        with:\n          node-version: 22\n      - run: npm ci" : ""}`
    : `      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - uses: oven-sh/setup-bun@v2
${installApp ? "      - run: npm ci\n" : ""}      - name: Build kiku from the action revision
        env:
          KIKU_REF: ${tag}
        run: |
          git init -q "$RUNNER_TEMP/kiku"
          git -C "$RUNNER_TEMP/kiku" fetch --depth=1 https://github.com/sakimyto/kiku.git "$KIKU_REF"
          git -C "$RUNNER_TEMP/kiku" checkout --detach FETCH_HEAD
          (cd "$RUNNER_TEMP/kiku" && bun install --frozen-lockfile && bun run build)
          mkdir -p node_modules/@sakimyto
          ln -sfnT "$RUNNER_TEMP/kiku" node_modules/@sakimyto/kiku`;
  return `name: Kiku UI checks
on: [push, pull_request]
permissions:
  contents: read

jobs:
  check:
    runs-on: ubuntu-latest
    steps:
${bootstrap()}
      - uses: sakimyto/kiku@${tag}
        with:
          mode: check
          target: ${stack.target}

  verify:
    runs-on: ubuntu-latest
    steps:
${bootstrap(!html)}
      - name: Start app and wait for HTTP
        run: |
          ${stack.start} > "$RUNNER_TEMP/app.log" 2>&1 &
          for attempt in {1..60}; do
            if curl --fail --silent --output /dev/null ${url}; then exit 0; fi
            sleep 1
          done
          cat "$RUNNER_TEMP/app.log"
          exit 1
      - uses: sakimyto/kiku@${tag}
        with:
          mode: verify
          url: ${url}
`;
}

export function generateSetupKit(options: { stack: SetupStack; tool: SetupTool; lang: "en" | "ja" }): SetupKit {
  const { tool, lang } = options;
  const stack = stacks[options.stack];
  const t = (en: string, ja: string) => lang === "ja" ? ja : en;
  const url = `http://127.0.0.1:${stack.port}`;
  const badgeMarkdown = "[![kiku UI checks](https://img.shields.io/badge/UI_checks-kiku-744629.svg)](https://kiku.sakimyto.com)";
  const kikuContract = `export default {
  roles: {
    ${stack.role}: {
      base: ["grid", "gap-4", "p-4"],
      ownedProperties: ["display", "gap", "padding"],
    },
  },
};
`;
  const files: SetupFile[] = [];
  function add(id: string, filename: string, label: string, lang: string, content: string, note: string) {
    files.push({ id, filename, label, lang, content, note });
  }
  const release = NPM_PUBLISHED
    ? t(
      `Uses ${KIKU_PACKAGE_NAME} from npm with Node 20+ (including playwright-core for live verification).`,
      `Node 20 以上で npm の ${KIKU_PACKAGE_NAME} を直接実行します（実ブラウザ検証用に playwright-core も同梱実行）。`,
    )
    : t(pendingNote("en"), pendingNote("ja"));
  const startNote = t("Start the app in a second terminal from the same app root", "同じアプリのルートで別のターミナルを開き、開発サーバーを起動");
  const quickstartContent = NPM_PUBLISHED
    ? `# ${t("Run from your app root with Node 20+ installed.", "Node 20 以上を用意し、アプリのルートで実行。")}
npx -y ${KIKU_PACKAGE_NAME} check ${stack.target} --format pretty

# ${startNote}:
# ${stack.start}
npx -y playwright-core install chromium
npx -y -p ${KIKU_PACKAGE_NAME} -p playwright-core kiku verify ${url} --viewports 375x812,1280x800
`
    : `# ${t("Run from your app root with Bun and Node 20+ installed.", "BunとNode 20以上を用意し、アプリのルートで実行。")}
git clone https://github.com/sakimyto/kiku.git ../kiku
(cd ../kiku && bun install --frozen-lockfile && bun run build && bunx playwright-core install chromium)
node ../kiku/dist/cli.js check ${stack.target} --format pretty

# ${startNote}:
# ${stack.start}
node ../kiku/dist/cli.js verify ${url} --viewports 375x812,1280x800
`;
  add("quickstart", "quickstart.sh", t("Run locally", "ローカルで実行"), "bash", quickstartContent,
    release + (options.stack === "nextjs" ? t(" For src/app projects, replace app with src/app.", " src/app構成では対象のappをsrc/appに変更してください。") : ""));

  const mergeNote = t("Merge this snippet into any existing file.", "既存ファイルがあれば該当部分を追記してください。");
  const mcpNote = NPM_PUBLISHED
    ? t("Runs kiku mcp over stdio via npx with playwright-core (Node 20+).", "Node 20 以上で npx 経由の kiku mcp を playwright-core 同梱で stdio 起動します。")
    : t("Launch from the app root, or replace the relative CLI path with its absolute path.", "アプリのルートから起動するか、CLIのパスを絶対パスに置き換えてください。");
  const rule = t(
    `For UI changes, run kiku_check on ${stack.target} and kiku_verify on the running app at ${url}.\nFix the reported element and rerun the failing check at 375×812 and 1280×800.`,
    `UI変更時はkiku_checkの対象を${stack.target}にし、起動中の${url}をkiku_verifyで確認する。\n指摘された要素を修正し、375×812と1280×800で再検証する。`
  );
  if (tool === "github-actions") {
    add("workflow", ".github/workflows/kiku.yml", t("Check pull requests", "PRを検査"), "yaml", workflow(stack, options.stack === "html"), NPM_PUBLISHED
      ? t(
        `Uses sakimyto/kiku@v${KIKU_VERSION} (provisions ${KIKU_PACKAGE_NAME}@${KIKU_VERSION} and playwright-core). Framework jobs assume npm ci and a dev script.`,
        `sakimyto/kiku@v${KIKU_VERSION}（${KIKU_PACKAGE_NAME}@${KIKU_VERSION} と playwright-core を自動取得）を使います。フレームワーク用ジョブは npm ci と dev スクリプトを前提とします。`,
      )
      : t(
        `Use v${KIKU_VERSION} once tagged. Until then replace every v${KIKU_VERSION} (including KIKU_REF) with the same reviewed full commit SHA. Framework jobs assume npm ci and a dev script.`,
        `v${KIKU_VERSION}はタグ作成後に使えます。それまではKIKU_REFを含むすべてのv${KIKU_VERSION}を確認済みの同一コミットの完全なSHAに置き換えてください。フレームワーク用ジョブはnpm ciとdevスクリプトを前提とします。`,
      ));
  } else {
    const cursor = tool === "cursor";
    const mcpCommand = NPM_PUBLISHED ? "npx" : "node";
    const mcpArgs = NPM_PUBLISHED
      ? ["-y", "-p", KIKU_PACKAGE_NAME, "-p", "playwright-core", "kiku", "mcp"]
      : ["../kiku/dist/cli.js", "mcp"];
    if (tool === "codex") {
      add("mcp", "~/.codex/config.toml", "Codex MCP", "toml", `[mcp_servers.kiku]\ncommand = "${mcpCommand}"\nargs = ${JSON.stringify(mcpArgs)}`, mergeNote + " " + mcpNote);
    } else {
      const config = { mcpServers: { kiku: { command: mcpCommand, args: mcpArgs } } };
      add("mcp", cursor ? ".cursor/mcp.json" : ".mcp.json", `${names[tool]} MCP`, "json", JSON.stringify(config, null, 2), mergeNote + " " + mcpNote);
    }
    const filename = cursor ? ".cursor/rules/kiku.mdc" : tool === "codex" ? "AGENTS.md" : "CLAUDE.md";
    const frontmatter = cursor ? "---\ndescription: Verify UI changes with kiku\nalwaysApply: true\n---\n\n" : "";
    add("rules", filename, t("Project rules", "プロジェクトのルール"), "markdown", frontmatter + rule, mergeNote);
  }
  add("badge", "README.md", t("README badge", "READMEバッジ"), "markdown", badgeMarkdown, mergeNote);
  add("contract", "kiku.contract.ts", t("Starter contract", "最初のデザイン契約"), "typescript", kikuContract, t("Place at the app root for automatic discovery.", "自動検出できるよう、アプリのルートに保存してください。"));
  return {
    summary: t(`Check ${stack.name} UI in ${stack.target} and on port ${stack.port} with ${names[tool]}.`, `${names[tool]}で${stack.name}の${stack.target}とポート${stack.port}の画面を検査します。`),
    files, badgeMarkdown, kikuContract,
  };
}
