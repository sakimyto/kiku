import { button, copyButton } from "../design-system/patterns.ts";
import { esc } from "./html.ts";
import { REPO, type Locale } from "./routes.ts";

export function betaFeedback(lang: Locale) {
  const t = (en: string, ja: string) => lang === "ja" ? ja : en;
  const href = REPO + "/issues/new?template=beta.yml";
  const title = t("Share a test result", "検査結果を共有する");
  const version = "npx -y @sakimyto/kiku@latest --version";
  const check = t("Check the latest stable version on npm", "npm の最新安定版を確認");
  const note = t(
    "Did kiku miss a bug or confirm a repair? Share the outcome, control, action and timing. We group reports by these four choices to prioritize regression tests. GitHub publishes your username and choices. Skip this if either could identify a private project. Copying the AI request sends nothing.",
    "見逃しや修正確認の事例を、判定・部品・操作・表示のタイミングの4項目で共有できます。この4項目で報告を集計し、どの操作から回帰テストに加えるかを決めます。GitHubでは投稿者名と回答が公開されます。非公開案件が推測できる場合は投稿しないでください。依頼文をコピーしても送信されません。",
  );
  // A static instruction. Never interpolate a page URL, pasted source or findings.
  const prompt = t(
    "Prepare a public beta issue for sakimyto/kiku. Use only the four choices in .github/ISSUE_TEMPLATE/beta.yml (outcome, control, interaction, timing) and the default title. Ask me for any missing categories. Do not include project details, names, URL, code, logs, images, IDs or secrets. Stop for security issues or identification risks. Check for duplicates using only the categories. Show me the public GitHub username, title and full body. Wait for my explicit permission to publish these choices with this username and reuse the case for regression tests. Only then create one issue. If the result is unclear, check without a retry.",
    "sakimyto/kiku への公開Issue案を作ってください。.github/ISSUE_TEMPLATE/beta.yml の既定の件名と判定・部品・操作・表示タイミングの選択肢だけを使い、不明点は私に確認してください。案件情報、名前、URL、コード、ログ、画像、ID、秘密情報は含めず、脆弱性や特定の恐れがあれば中止してください。分類だけで重複を確認し、公開されるGitHub投稿者名・件名・本文を私に提示してください。この投稿者名での公開と回帰検査への利用を私が明示的に承認した場合だけ1件投稿してください。結果不明なら再送せず確認してください。",
  );
  const demoTitle = t("Find a focus bug in the public demo", "公開デモでフォーカスの不具合を見つける");
  const demoNote = t(
    "Use Node.js 20+ in an empty directory. The first command installs Chromium. The second checks our public demo. Look for FOCUS_TRAP_ESCAPE when Tab leaves the dialog. Exit code 1 means kiku found errors.",
    "Node.js 20 以上で、空のディレクトリから実行してください。1行目で Chromium を導入し、2行目で公開デモを検査します。Tab でフォーカスがダイアログから抜けると FOCUS_TRAP_ESCAPE が表示されます。エラーを検出したため終了コードは 1 になります。",
  );
  const install = "npx -y playwright-core@1.65.2 install chromium";
  const verify = "npx -y --package=@sakimyto/kiku@latest --package=playwright-core@1.65.2 kiku verify https://kiku.sakimyto.com/demo-broken --block-mutations always --budget 6000 --format pretty";
  const commands = install + "\n" + verify;
  const localTitle = t("Verify a repair locally", "手元で修正を確かめる");
  const localNote = t(
    "This demo uses the latest stable release of kiku and installs Chromium if needed. Renaming a button leaves the focus bug in place. Fixing the keyboard behavior clears it. Expect 1 → 1 → 0 and exit code 0. The example runs on your machine.",
    "kiku の最新安定版を使い、必要に応じて Chromium を導入します。ボタンの名前だけ変えても問題は残り、キー操作を直すと解消します。指摘は 1 → 1 → 0、終了コードは 0 です。検査は手元で完結します。",
  );
  const localCommand = 'npx -y --package=@sakimyto/kiku@latest --package=playwright-core@1.65.2 --call "playwright-core install chromium && kiku demo"';
  const html = `<aside id="beta-demo" class="feature-card stack stack-tight" aria-labelledby="beta-demo-title">
    <h3 id="beta-demo-title">${esc(demoTitle)}</h3>
    <p class="prose">${esc(demoNote)}</p>
    <p class="prose"><code>${esc(install)}</code><br><code>${esc(verify)}</code></p>
    ${copyButton("beta-commands", t("Copy demo commands", "デモのコマンドをコピー"), commands)}
  </aside>
  <aside id="beta-repair" class="feature-card stack stack-tight" aria-labelledby="beta-repair-title">
    <h3 id="beta-repair-title">${esc(localTitle)}</h3>
    <p class="prose">${esc(localNote)}</p>
    <p class="prose"><code>${esc(localCommand)}</code></p>
    ${copyButton("beta-repair-command", t("Copy repair demo", "修正デモのコマンドをコピー"), localCommand)}
  </aside>
  <aside id="beta" class="feature-card stack stack-tight" aria-labelledby="beta-title">
    <h3 id="beta-title">${esc(title)}</h3>
    <p class="prose">${esc(check)}<br><code>${esc(version)}</code></p>
    <p class="prose">${esc(note)}</p>
    <div class="hero-actions">
      ${copyButton("beta-request", t("Copy request for my AI", "AI への依頼文をコピー"), prompt)}
      <a class="${button("secondary")} btn-link" href="${href}" rel="noreferrer">${t("Open GitHub form", "GitHub の報告フォームを開く")}</a>
    </div>
  </aside>`;
  const demoMd = [demoTitle, "", demoNote, "", "```sh", commands, "```", "", localTitle, "", localNote, "", "```sh", localCommand, "```"].join("\n");
  return { html, prompt, md: `${demoMd}\n\n${check}\n\n\`${version}\`\n\n${note}\n\n[${title}](${href})` };
}
