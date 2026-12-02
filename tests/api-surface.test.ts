import { describe, expect, test } from "bun:test";
import * as ui from "../src/ui.ts";
import * as prim from "../src/primitives.ts";
import * as els from "../src/elements.ts";
import * as thm from "../src/theme.ts";
import * as vite from "../src/vite-plugin.ts";
import * as esb from "../src/esbuild-plugin.ts";
import * as orc from "../src/oracle-entry.ts";
import * as pcss from "../src/postcss-plugin.ts";
import * as nxt from "../src/next-plugin.ts";

const EXPECTED_EXPORTS: Record<string, Record<string, string>> = {
  "./ui": {
    __kikuLookup: "function",
    createKiku: "function",
    createKikuUi: "function",
    kiku: "function",
  },
  "./primitives": {
    KIKU_PRIMITIVES_RUNTIME_SCRIPT: "string",
    accordionAttrs: "function",
    alertDialogAttrs: "function",
    buttonAttrs: "function",
    comboboxAttrs: "function",
    dialogAttrs: "function",
    drawerAttrs: "function",
    fieldAttrs: "function",
    menuAttrs: "function",
    popoverAttrs: "function",
    selectAttrs: "function",
    switchAttrs: "function",
    tabsAttrs: "function",
    toHtmlAttrs: "function",
    toReactProps: "function",
    toastAttrs: "function",
    tooltipAttrs: "function",
  },
  "./elements": {
    KIKU_ELEMENTS_RUNTIME_SCRIPT: "string",
    KIKU_ELEMENT_TAGS: "object",
    defineKikuElements: "function",
  },
  "./theme": {
    createThemeController: "function",
    getThemeInitScript: "function",
  },
  "./vite": {
    RESOLVED_VIRTUAL_CSS_ID: "string",
    VIRTUAL_CSS_ID: "string",
    kikuVitePlugin: "function",
    loadContractSyncFallback: "function",
  },
  "./esbuild": {
    KIKU_ESBUILD_VIRTUAL_CSS_ID: "string",
    kikuEsbuildPlugin: "function",
  },
  "./oracle": {
    KIKU_MCP_RESOURCES: "object",
    KIKU_MCP_TOOLS: "object",
    KikuOracleEngine: "function",
    handleMcpRequest: "function",
    startMcpStdioServer: "function",
  },
  "./postcss": {
    kikuPostcssPlugin: "function",
    processCssWithKiku: "function",
  },
  "./next": {
    prepareKikuNextAssets: "function",
    withKiku: "function",
  },
};

const MODULES: Record<string, Record<string, unknown>> = {
  "./ui": ui,
  "./primitives": prim,
  "./elements": els,
  "./theme": thm,
  "./vite": vite,
  "./esbuild": esb,
  "./oracle": orc,
  "./postcss": pcss,
  "./next": nxt,
};

describe("Public subpath and internal module API locks", () => {
  for (const [entry, expected] of Object.entries(EXPECTED_EXPORTS)) {
    test(`entrypoint "${entry}" preserves every exported symbol and runtime type`, () => {
      const mod = MODULES[entry]!;
      for (const [name, expectedType] of Object.entries(expected)) {
        expect(name in mod, `Missing export ${entry}:${name}`).toBe(true);
        expect(String(typeof mod[name]), `Wrong type for ${entry}:${name}`).toBe(expectedType);
      }
    });
  }
});
