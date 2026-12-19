import { REPO, type Locale } from "./routes.ts";

export const KIKU_PACKAGE_NAME = "@sakimyto/kiku";
export const KIKU_VERSION = "0.1.16";
export const NPM_PUBLISHED = true;
export const runners = ["npm", "pnpm", "bun", "github"] as const;
export type Runner = typeof runners[number];
export const defaultRunner: Runner = NPM_PUBLISHED ? "npm" : "github";

export const runnerLabel = { github: "GitHub", npm: "npm", pnpm: "pnpm", bun: "bun" };
const launcher = { github: 'node "$KIKU_CLI"', npm: "npx", pnpm: "pnpm dlx", bun: "bunx" };
export const kikuCommand = (runner: Runner, args: string) =>
  `${launcher[runner]}${runner === "github" ? "" : " " + KIKU_PACKAGE_NAME} ${args}`;
export const kikuLiveCommand = (runner: Runner, args: string) =>
  runner === "github"
    ? `node "$KIKU_CLI" ${args}`
    : `npx -y -p ${KIKU_PACKAGE_NAME} -p playwright-core kiku ${args}`;
const githubInstall = `git clone ${REPO}.git\ncd kiku\nbun install --frozen-lockfile\nbun run build\nKIKU_CLI="$PWD/dist/cli.js"`;
export const installCommand = (runner: Runner) => runner === "github" ? githubInstall
  : `${{ npm: "npm i -D", pnpm: "pnpm add -D", bun: "bun add -d" }[runner]} ${KIKU_PACKAGE_NAME} playwright-core`;
export const runnerPending = (runner: Runner) => !NPM_PUBLISHED && runner !== "github";
export const pendingNote = (lang: Locale) => lang === "ja"
  ? `${KIKU_PACKAGE_NAME} の公開後に npm・pnpm・bun を使えます。現在は GitHub からビルドしてください。`
  : `npm, pnpm and bun work after ${KIKU_PACKAGE_NAME} is published. Use the GitHub build today.`;
