// SPDX-License-Identifier: MIT
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ComponentCodeFormat } from "./catalog.ts";

export type DetectedStack = {
  framework: "next" | "nuxt" | "astro" | "svelte" | "vue" | "react" | "vite" | "html";
  format: ComponentCodeFormat;
  packageJson: string;
  packageManager: "npm" | "pnpm" | "yarn" | "bun";
  devUrl: string | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function detectPackageManager(cwd: string, field: unknown): DetectedStack["packageManager"] {
  const declared = typeof field === "string" ? field.split("@", 1)[0] : undefined;
  if (declared === "npm" || declared === "pnpm" || declared === "yarn" || declared === "bun") return declared;
  if (existsSync(join(cwd, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(join(cwd, "yarn.lock"))) return "yarn";
  if (existsSync(join(cwd, "bun.lock")) || existsSync(join(cwd, "bun.lockb"))) return "bun";
  return "npm";
}

export function detectStack(cwd: string): DetectedStack | null {
  const packageJson = resolve(cwd, "package.json");
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(packageJson, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
  if (!isRecord(manifest)) return null;

  const { dependencies, devDependencies, peerDependencies, packageManager: declared } = manifest;
  const names = new Set([dependencies, devDependencies, peerDependencies].filter(isRecord).flatMap(deps => Object.keys(deps)));
  const packageManager = detectPackageManager(cwd, declared);
  const stack = (framework: DetectedStack["framework"], format: ComponentCodeFormat, port?: number): DetectedStack =>
    ({ framework, format, packageJson, packageManager, devUrl: port === undefined ? null : "http://localhost:" + port });

  if (names.has("next")) return stack("next", "react", 3000);
  if (names.has("nuxt")) return stack("nuxt", "vue", 3000);
  if (names.has("astro")) return stack("astro", names.has("@astrojs/react") ? "react" : names.has("@astrojs/vue") ? "vue" : "html", 4321);
  if (names.has("svelte") || names.has("@sveltejs/kit")) return stack("svelte", "html", 5173);
  if (names.has("vue")) return stack("vue", "vue", 5173);
  if (names.has("react") || names.has("preact")) return stack("react", "react", names.has("vite") ? 5173 : 3000);
  if (names.has("vite")) return stack("vite", "html", 5173);
  return stack("html", "html");
}
