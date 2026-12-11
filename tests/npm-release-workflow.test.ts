// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { expect, test } from "bun:test";

type Job = {
  if?: string;
  needs?: string[];
  permissions?: Record<string, string>;
  steps: Array<{ run?: string; uses?: string; with?: Record<string, unknown> }>;
};

const workflow = readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8");
const { jobs } = Bun.YAML.parse(workflow) as { jobs: Record<string, Job> };
const { publish, verify } = jobs;
assert.ok(publish && verify);

test("only the tag-gated, verified npm job can obtain OIDC credentials", () => {
  expect(Object.entries(jobs).filter(([, job]) => job.permissions?.["id-token"] === "write").map(([id]) => id))
    .toEqual(["publish"]);
  expect(publish.if).toBe("startsWith(github.ref, 'refs/tags/v')");
  expect(publish.needs).toEqual(["verify", "cross-engine", "consumer-smoke", "xplat-native"]);
  expect(publish.permissions).toEqual({ contents: "read", "id-token": "write" });
  expect(verify.steps.some(step => step.run?.includes("git merge-base --is-ancestor HEAD origin/main"))).toBe(true);
  expect(publish.steps.map(step => step.uses?.split("@")[0]).filter(Boolean))
    .toEqual(["actions/setup-node", "actions/download-artifact"]);
});

test("npm is tokenless and publishes only the verified artifact with provenance and the selected tag", () => {
  expect(workflow).not.toMatch(/\b(?:NPM_TOKEN|NODE_AUTH_TOKEN)\b|npm stage publish/);
  const commands = publish.steps.flatMap(step => step.run?.split("\n") ?? []);
  expect(commands.filter(line => line.startsWith("npm publish "))).toEqual([
    'npm publish ".release/sakimyto-kiku-${RELEASE_VERSION}.tgz" --provenance --access public --tag "$NPM_TAG" --registry https://registry.npmjs.org/',
  ]);
  expect(workflow).toContain("NPM_TAG: ${{ needs.verify.outputs.npm_tag }}");
  expect(workflow).toContain("RELEASE_VERSION: ${{ needs.verify.outputs.version }}");
});

test("smoke tags can never create or promote a GitHub Release", () => {
  expect(jobs["github-release"]?.if).toBe("needs.verify.outputs.npm_tag == 'latest'");
  expect(jobs["github-release"]?.needs).toEqual(["verify", "publish"]);
  expect(jobs["github-release"]?.permissions).toEqual({ contents: "write" });
  const releaseWriters = Object.entries(jobs).filter(([, job]) =>
    job.steps.some(step => /gh release (?:create|edit|upload)/.test(step.run ?? "")),
  );
  expect(releaseWriters.map(([id]) => id)).toEqual(["github-release"]);
});
