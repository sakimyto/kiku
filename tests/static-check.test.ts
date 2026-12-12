import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseContractBoundary } from "../src/contract.ts";
import { runStaticCheck } from "../src/static-check.ts";

const ROOT = join(import.meta.dir, "..");
const FIXTURES = join(ROOT, "fixtures");

describe("kiku check (static contextual & state compiler)", () => {
  test("catches parent-child contrast, role misuse, inert CSS, missing states, raw z-index, clip risk, and contract lock", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-static-"));
    try {
      const contract = await parseContractBoundary({
        designMdPath: join(FIXTURES, "DESIGN.md"),
        themeCssPath: join(FIXTURES, "theme.css"),
        contractPath: join(FIXTURES, "kiku.contract.ts"),
      });

      const res = runStaticCheck({
        contract,
        files: [join(FIXTURES, "broken-app", "SettingsPage.tsx")],
        cwd: ROOT,
        manifestPath: join(tmp, "manifest.json"),
      });

      const codes = new Set(res.diagnostics.map((d) => d.code));
      expect(res.passed).toBe(false);
      expect(codes.has("TREE_CONTRAST_FAIL")).toBe(true);
      expect(codes.has("COLOR_ROLE_MISUSE")).toBe(true);
      expect(codes.has("INVALID_CSS_INERT_PROP")).toBe(true);
      expect(codes.has("INVALID_PARENT_DEPENDENCY")).toBe(true);
      expect(codes.has("CONFLICTING_UTILITY")).toBe(true);
      expect(codes.has("MISSING_INTERACTION_STATE")).toBe(true);
      expect(codes.has("RAW_ZINDEX_FORBIDDEN")).toBe(true);
      expect(codes.has("STATIC_CLIP_RISK")).toBe(true);
      expect(codes.has("ROLE_PROPERTY_OVERRIDE_FORBIDDEN")).toBe(true);

      const bugOnly = runStaticCheck({
        contract, files: [join(FIXTURES, "broken-app", "SettingsPage.tsx")], cwd: ROOT, enforcePolicy: false,
      });
      expect(bugOnly.passed).toBe(false);
      expect(bugOnly.diagnostics).toEqual(res.diagnostics.filter(d =>
        d.code !== "MISSING_INTERACTION_STATE" && d.code !== "RAW_ZINDEX_FORBIDDEN",
      ));
      expect(bugOnly.manifest.interactiveTargets).toEqual(res.manifest.interactiveTargets);

      // Contrast failure includes ranked OKLCH replacement suggestions
      const contrastDiag = res.diagnostics.find((d) => d.code === "TREE_CONTRAST_FAIL");
      expect(contrastDiag?.allowedReplacements?.length).toBeGreaterThan(0);

      // Cross-component contrast is delegated to manifest without false positive
      expect(res.manifest.staticUnknownContrastNodes.length).toBeGreaterThan(0);
      expect(
        res.manifest.interactiveTargets.some((t) => t.role === "dialog" && t.slot === "trigger")
      ).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("passes clean TSX fixture with zero errors", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-clean-"));
    try {
      const contract = await parseContractBoundary({
        designMdPath: join(FIXTURES, "DESIGN.md"),
        themeCssPath: join(FIXTURES, "theme.css"),
        contractPath: join(FIXTURES, "kiku.contract.ts"),
      });

      const res = runStaticCheck({
        contract,
        files: [join(FIXTURES, "clean-app", "CleanPage.tsx")],
        cwd: ROOT,
        manifestPath: join(tmp, "manifest.json"),
      });

      expect(res.diagnostics).toEqual([]);
      expect(res.passed).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("catches ANTI_HACK_REGRESSION when data-kiku-ignore / unsafe-* increase or widgets drop", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "kiku-antihack-"));
    try {
      const manifestPath = join(tmp, "manifest.json");
      const contract = await parseContractBoundary({
        designMdPath: join(FIXTURES, "DESIGN.md"),
        themeCssPath: join(FIXTURES, "theme.css"),
        contractPath: join(FIXTURES, "kiku.contract.ts"),
      });

      // Establish baseline from clean app
      runStaticCheck({
        contract,
        files: [join(FIXTURES, "clean-app", "CleanPage.tsx")],
        cwd: ROOT,
        manifestPath,
        acceptBaseline: true,
      });

      // Now run against hacked page
      const hackedRes = runStaticCheck({
        contract,
        files: [join(FIXTURES, "anti-hack-app", "HackedPage.tsx")],
        cwd: ROOT,
        manifestPath,
      });

      const antiHackDiags = hackedRes.diagnostics.filter((d) => d.code === "ANTI_HACK_REGRESSION");
      expect(antiHackDiags.length).toBeGreaterThanOrEqual(3);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("catches DEEP_CARD_NESTING and evaluates ternary variant contrast branches in kiku()", async () => {
    const { writeFileSync } = await import("node:fs");
    const tmp = mkdtempSync(join(tmpdir(), "kiku-nest-"));
    try {
      const samplePath = join(tmp, "Sample.tsx");
      writeFileSync(
        samplePath,
        `import { kiku } from "kiku/ui";
export function Sample({ alt }: { alt: boolean }) {
  return (
    <div className="bg-surface-card p-4">
      <div className="bg-surface-card p-4">
        <div className="bg-surface-card p-4">
          <button className={kiku("button", { variant: alt ? "lowContrast" : "primary", size: "md" })}>
            分岐
          </button>
        </div>
      </div>
    </div>
  );
}`
      );

      const contract = await parseContractBoundary({
        designMdPath: join(FIXTURES, "DESIGN.md"),
        themeCssPath: join(FIXTURES, "theme.css"),
        contractPath: join(FIXTURES, "kiku.contract.ts"),
        contractInput: {
          roles: {
            button: {
              base: ["hover:opacity-90", "focus-visible:outline-2", "disabled:opacity-50"],
              variants: {
                variant: {
                  primary: ["bg-surface-accent", "text-ink-on-accent"],
                  lowContrast: ["bg-surface-card", "text-ink-faint"],
                },
                size: { md: ["px-4", "py-2", "text-sm"] },
              },
              ownedProperties: ["background", "color"],
            },
          },
        },
      });

      const res = runStaticCheck({
        contract,
        files: [samplePath],
        cwd: tmp,
      });

      const codes = new Set(res.diagnostics.map((d) => d.code));
      expect(codes.has("DEEP_CARD_NESTING")).toBe(true);
      expect(codes.has("TREE_CONTRAST_FAIL")).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("native <dialog> requires open state but not JS-only closing state, while custom dialog panels still require closing", async () => {
    const { writeFileSync } = await import("node:fs");
    const tmp = mkdtempSync(join(tmpdir(), "kiku-native-dialog-"));
    try {
      const contract = await parseContractBoundary({ contractInput: {} });
      const cleanNative = join(tmp, "CleanNativeDialog.tsx");
      writeFileSync(
        cleanNative,
        `export function CleanNativeDialog() {
  return <dialog className="k-dialog open:block"><p>Hi</p></dialog>;
}\n`
      );
      const missingOpenNative = join(tmp, "MissingOpenNativeDialog.tsx");
      writeFileSync(
        missingOpenNative,
        `export function MissingOpenNativeDialog() {
  return <dialog className="k-dialog"><p>Hi</p></dialog>;
}\n`
      );
      const customPanel = join(tmp, "CustomDialogPanel.tsx");
      writeFileSync(
        customPanel,
        `export function CustomDialogPanel() {
  return <div data-role="dialog"><div data-slot="panel" className="open:block"><p>Hi</p></div></div>;
}\n`
      );
      const customPascalDialog = join(tmp, "CustomPascalDialog.tsx");
      writeFileSync(
        customPascalDialog,
        `function Dialog(props: { children?: unknown; className?: string; "data-role"?: string; "data-slot"?: string }) {
  return <div {...props} />;
}
export function CustomPascalDialog() {
  return <Dialog data-role="dialog" data-slot="panel" className="open:block"><p>Hi</p></Dialog>;
}\n`
      );
      const uppercaseHtmlDialog = join(tmp, "uppercase-dialog.html");
      writeFileSync(
        uppercaseHtmlDialog,
        `<!doctype html><DIALOG class="k-dialog open:block"><p>Hi</p></DIALOG>\n`
      );
      const missingOpenHtmlUpper = join(tmp, "missing-open-upper.html");
      writeFileSync(
        missingOpenHtmlUpper,
        `<!doctype html><DIALOG class="k-dialog"><p>Hi</p></DIALOG>\n`
      );
      const bareVueDialog = join(tmp, "BareVueDialog.vue");
      writeFileSync(
        bareVueDialog,
        `<template><Dialog><p>Hi</p></Dialog></template>\n`
      );
      const customVueDialogPanel = join(tmp, "CustomVueDialogPanel.vue");
      writeFileSync(
        customVueDialogPanel,
        `<template><Dialog data-role="dialog" data-slot="panel" class="open:block"><p>Hi</p></Dialog></template>\n`
      );
      const nativeVueDialog = join(tmp, "NativeVueDialog.vue");
      writeFileSync(
        nativeVueDialog,
        `<template><dialog class="k-dialog open:block"><p>Hi</p></dialog></template>\n`
      );

      expect(
        runStaticCheck({ contract, files: [cleanNative, uppercaseHtmlDialog, bareVueDialog, nativeVueDialog], cwd: tmp }).diagnostics
      ).toEqual([]);

      const openDiags = runStaticCheck({ contract, files: [missingOpenNative], cwd: tmp }).diagnostics;
      expect(openDiags.map((d) => `${d.code}:${d.context?.missingState}`)).toEqual(["MISSING_INTERACTION_STATE:open"]);

      const htmlUpperOpenDiags = runStaticCheck({ contract, files: [missingOpenHtmlUpper], cwd: tmp }).diagnostics;
      expect(htmlUpperOpenDiags.map((d) => `${d.code}:${d.context?.missingState}`)).toEqual(["MISSING_INTERACTION_STATE:open"]);

      const customDiags = runStaticCheck({ contract, files: [customPanel], cwd: tmp }).diagnostics;
      expect(customDiags.map((d) => `${d.code}:${d.context?.missingState}`)).toEqual(["MISSING_INTERACTION_STATE:closing"]);

      const pascalDiags = runStaticCheck({ contract, files: [customPascalDialog], cwd: tmp }).diagnostics;
      expect(pascalDiags.map((d) => `${d.code}:${d.context?.missingState}`)).toEqual(["MISSING_INTERACTION_STATE:closing"]);

      const vuePanelDiags = runStaticCheck({ contract, files: [customVueDialogPanel], cwd: tmp }).diagnostics;
      expect(vuePanelDiags.map((d) => `${d.code}:${d.context?.missingState}`)).toEqual(["MISSING_INTERACTION_STATE:closing"]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("classifies text-shadow-* separately from text color without hiding real conflicts", async () => {
    const { writeFileSync } = await import("node:fs");
    const tmp = mkdtempSync(join(tmpdir(), "kiku-text-shadow-"));
    try {
      const contract = await parseContractBoundary({ contractInput: {} });
      const cleanPath = join(tmp, "ShadowHeading.tsx");
      writeFileSync(
        cleanPath,
        `export function ShadowHeading() {
  return (
    <div>
      <h1 className="text-pop-yellow text-shadow-comic">Title</h1>
      <p className="text-red-500 text-shadow-md">Subtitle</p>
    </div>
  );
}\n`
      );
      const cleanDiags = runStaticCheck({ contract, files: [cleanPath], cwd: tmp }).diagnostics;
      expect(cleanDiags.filter((d) => d.code === "CONFLICTING_UTILITY")).toEqual([]);

      const brokenColorPath = join(tmp, "ConflictingColors.tsx");
      writeFileSync(
        brokenColorPath,
        `export function ConflictingColors() {
  return <p className="text-red-500 text-blue-500">Conflict</p>;
}\n`
      );
      const colorDiags = runStaticCheck({ contract, files: [brokenColorPath], cwd: tmp }).diagnostics;
      expect(colorDiags.some((d) => d.code === "CONFLICTING_UTILITY")).toBe(true);

      const brokenShadowPath = join(tmp, "ConflictingShadows.tsx");
      writeFileSync(
        brokenShadowPath,
        `export function ConflictingShadows() {
  return <p className="text-shadow-sm text-shadow-lg">Conflict</p>;
}\n`
      );
      const shadowDiags = runStaticCheck({ contract, files: [brokenShadowPath], cwd: tmp }).diagnostics;
      expect(shadowDiags.some((d) => d.code === "CONFLICTING_UTILITY")).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

test("distinguishes component names from positional and flex child utilities", async () => {
  const base = await parseContractBoundary({});
  const contract = { ...base, visual: { ...base.visual, space: { ...base.visual.space, gutter: 12 } } };
  const file = "component.tsx";
  const diagnostics = (name: string) => runStaticCheck({
    contract, files: [file],
    inMemoryFiles: new Map([[file, `export const C = <div className="block"><div className="${name}"/></div>`]]),
  }).diagnostics.map(d => d.code);

  for (const name of ["growing-card__title", "shrinkable", "grow-panel", "flex-1-card",
    "top-banner", "bottom-toolbar", "left-panel", "right-arrow", "inset-shadow-sm"]) {
    expect(diagnostics(name)).toEqual([]);
  }
  for (const name of ["top-0", "right-auto", "bottom-1/2", "left-full", "inset-x-1.5",
    "inset-y-px", "inset-block-0", "top-gutter", "bottom-[3rem]", "left-(--offset)"]) {
    expect(diagnostics(name)).toContain("INVALID_CSS_INERT_PROP");
  }
  for (const name of ["grow", "grow-0", "shrink-2", "shrink-[3]", "flex-1", "flex-auto", "flex-initial", "flex-none"]) {
    expect(diagnostics(name)).toContain("INVALID_PARENT_DEPENDENCY");
  }
});
