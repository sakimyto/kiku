import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleMcpRequest } from "../src/mcp.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import { proposeRuntimeFixFromText, type RuntimeFixProposal } from "../src/propose-fix.ts";
import { VIOLATION_TO_INVARIANT, type OracleViolation } from "../src/types.ts";

function makeViolation(
  code: OracleViolation["code"],
  overrides: Partial<OracleViolation> = {}
): OracleViolation {
  return {
    id: `v-${code.toLowerCase()}`,
    severity: "error",
    invariantId: VIOLATION_TO_INVARIANT[code],
    code,
    viewport: "1280x800",
    statePath: ["initial"],
    target: {
      selector: "#target-el",
      role: "button",
      textPreview: "Save",
      sourceHint: "src/Card.tsx:2",
      classes: [],
    },
    measured: {},
    occurrences: 1,
    fixHint: {
      cause: "test",
      suggestedActions: ["Use text-ink-primary"],
    },
    ...overrides,
  };
}

describe("propose-fix 2.0: multi-line JSX, class helpers, dark-mode preservation, and live verify-after-patch", () => {
  test("patches multi-line JSX opening tags with cn()/clsx()/twMerge() while preserving conditional expressions", () => {
    const source = [
      "export function ActionButton({ isActive, extra }: { isActive: boolean; extra?: string }) {",
      "  return (",
      "    <button",
      '      id="save-btn"',
      '      type="button"',
      '      className={cn("p-1 outline-none", isActive && "bg-blue-500", extra)}',
      "      onClick={() => console.log('ok')}",
      "    >",
      "      Save",
      "    </button>",
      "  );",
      "}",
    ].join("\n");

    const v = makeViolation("FOCUS_RING_INVISIBLE", {
      target: { selector: "#save-btn", role: "button", textPreview: "Save", sourceHint: "src/ActionButton.tsx:3", classes: [] },
    });
    const { proposal, updatedSource } = proposeRuntimeFixFromText({
      violation: v,
      filePath: "src/ActionButton.tsx",
      line: 3,
      sourceText: source,
    });
    expect(proposal.patchAvailable).toBe(true);
    expect(updatedSource).toContain('className={cn("p-1 focus-visible:outline-2", isActive && "bg-blue-500", extra)}');
    expect(updatedSource).not.toContain("outline-none");
    expect(proposal.unifiedDiff).toContain("@@ -6,1 +6,1 @@");

    // Also works when line points directly at an attribute line inside the multi-line opening tag (e.g. tabIndex={5})
    const tabSource = [
      "export function JumpLink() {",
      "  return (",
      "    <button",
      '      id="jump"',
      "      tabIndex={5}",
      "    >",
      "      Jump",
      "    </button>",
      "  );",
      "}",
    ].join("\n");
    const tabRes = proposeRuntimeFixFromText({
      violation: makeViolation("POSITIVE_TABINDEX", {
        target: { selector: "#jump", role: "button", textPreview: "Jump", sourceHint: "src/JumpLink.tsx:5", classes: [] },
      }),
      filePath: "src/JumpLink.tsx",
      line: 5,
      sourceText: tabSource,
    });
    expect(tabRes.proposal.patchAvailable).toBe(true);
    expect(tabRes.updatedSource).toContain("tabIndex={0}");
  });

  test("preserves light-mode text color when patching dark-mode contrast in cn() and handles conditional-only helpers safely", () => {
    const darkSource = [
      "export function DarkNote({ bold }: { bold: boolean }) {",
      "  return (",
      "    <p",
      '      id="note"',
      '      className={cn("text-slate-900", "dark:text-slate-400", bold && "font-semibold")}',
      "    >",
      "      Details",
      "    </p>",
      "  );",
      "}",
    ].join("\n");

    const darkRes = proposeRuntimeFixFromText({
      violation: makeViolation("COMPUTED_CONTRAST_FAIL", {
        statePath: ["initial", "theme:dark"],
        target: { selector: "#note", role: "p", textPreview: "Details", sourceHint: "src/DarkNote.tsx:3", classes: [] },
        fixHint: { cause: "low dark contrast", suggestedActions: ["Switch ink to text-ink-primary"] },
      }),
      filePath: "src/DarkNote.tsx",
      line: 3,
      sourceText: darkSource,
    });
    expect(darkRes.proposal.patchAvailable).toBe(true);
    expect(darkRes.updatedSource).toContain(
      'className={cn("text-slate-900", "dark:text-ink-primary", bold && "font-semibold")}'
    );

    // Conditional-only cn(...) appends additive tokens at the end so Tailwind/twMerge precedence works
    const condOnlySource = `export const Pill = ({ on }: { on: boolean }) => <button id="pill" className={clsx(on && "bg-blue-500")}>Go</button>;`;
    const condRes = proposeRuntimeFixFromText({
      violation: makeViolation("TAP_TARGET_TOO_SMALL", {
        target: { selector: "#pill", role: "button", textPreview: "Go", sourceHint: "src/Pill.tsx:1", classes: [] },
      }),
      filePath: "src/Pill.tsx",
      line: 1,
      sourceText: condOnlySource,
    });
    expect(condRes.proposal.patchAvailable).toBe(true);
    expect(condRes.updatedSource).toBe(
      `export const Pill = ({ on }: { on: boolean }) => <button id="pill" className={clsx(on && "bg-blue-500", "min-h-11 min-w-11")}>Go</button>;`
    );

    // Static template literal without interpolation works, while dynamic CSS modules fall back safely to manual
    const tplSource = 'export const Box = () => <div id="box" className={`z-10 p-4`}>Hi</div>;';
    const tplRes = proposeRuntimeFixFromText({
      violation: makeViolation("OVERLAY_OCCLUDED", {
        target: { selector: "#box", role: "dialog", textPreview: "Hi", sourceHint: "src/Box.tsx:1", classes: [] },
      }),
      filePath: "src/Box.tsx",
      line: 1,
      sourceText: tplSource,
    });
    expect(tplRes.proposal.patchAvailable).toBe(true);
    expect(tplRes.updatedSource).toBe('export const Box = () => <div id="box" className={`layer-modal p-4`}>Hi</div>;');

    const cssModSource = 'export const ModBtn = () => <button id="mod" className={styles.btn}>Go</button>;';
    const cssModRes = proposeRuntimeFixFromText({
      violation: makeViolation("TAP_TARGET_TOO_SMALL", {
        target: { selector: "#mod", role: "button", textPreview: "Go", sourceHint: "src/ModBtn.tsx:1", classes: [] },
      }),
      filePath: "src/ModBtn.tsx",
      line: 1,
      sourceText: cssModSource,
    });
    expect(cssModRes.proposal.patchAvailable).toBe(false);
    expect(cssModRes.proposal.confidence).toBe("manual");
  });

  test("MCP kiku_propose_fix verify:true proves real-browser fix convergence and auto-rolls back unverified patches", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "kiku-verify-patch-"));
    const prevCwd = process.cwd();
    const liveHtmlPath = join(tmpDir, "index.html");
    const staleHtmlPath = join(tmpDir, "stale.html");
    const brokenMarkup = [
      '<!doctype html><html lang="en"><head><title>Verify Patch</title><style>',
      "body { margin: 24px; background: #ffffff; color: #111111; font-family: system-ui, sans-serif; }",
      "button { min-width: 48px; min-height: 48px; background: #111111; color: #ffffff; border: 1px solid #111111; }",
      "button:focus-visible { outline: 3px solid #1d4ed8; outline-offset: 2px; }",
      "</style></head><body><main><h1>Patch Verification</h1>",
      '<button',
      '  id="close-drawer"',
      '  type="button"',
      '  data-kiku-src="index.html:6"',
      '><svg width="16" height="16" aria-hidden="true"></svg></button>',
      "</main></body></html>",
    ].join("\n");
    writeFileSync(liveHtmlPath, brokenMarkup, "utf8");
    writeFileSync(staleHtmlPath, brokenMarkup.replace("index.html:6", "stale.html:6"), "utf8");

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const pathname = new URL(req.url).pathname;
        if (pathname === "/stale") {
          // Intentionally serves unchanged broken markup so verify:true must detect non-fix and roll back.
          return new Response(brokenMarkup.replace("index.html:6", "stale.html:6"), {
            headers: { "content-type": "text/html; charset=utf-8" },
          });
        }
        return new Response(readFileSync(liveHtmlPath, "utf8"), {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
    });
    const engine = new KikuOracleEngine();
    try {
      process.chdir(tmpDir);

      // 1. Live verified patch: verify -> propose_fix(apply:true, verify:true) -> verified:true on disk
      const verifyResp = await handleMcpRequest(engine, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "kiku_verify",
          arguments: { url: `http://127.0.0.1:${server.port}/`, viewports: ["1280x800"] },
        },
      });
      const initialReport = (verifyResp.result as { structuredContent: { violations: OracleViolation[] } })
        .structuredContent;
      const missingName = initialReport.violations.find((v) => v.code === "MISSING_ACCESSIBLE_NAME");
      expect(missingName).toBeDefined();

      const fixResp = await handleMcpRequest(engine, {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "kiku_propose_fix",
          arguments: { violationId: missingName!.id, apply: true, verify: true },
        },
      });
      expect((fixResp.result as { isError?: boolean }).isError).toBeUndefined();
      const fixData = (fixResp.result as { structuredContent: RuntimeFixProposal }).structuredContent;
      expect(fixData.patchAvailable).toBe(true);
      expect(fixData.applied).toBe(true);
      expect(fixData.verification).toEqual({
        verified: true,
        rolledBack: false,
        fixed: true,
        partial: false,
        remainingErrors: 0,
        newlyIntroduced: [],
      });
      expect(readFileSync(liveHtmlPath, "utf8")).toContain('aria-label="Close Drawer"');

      // 2. Unverified patch rollback: when live page stays broken, file on disk is automatically restored byte-for-byte
      const staleVerify = await handleMcpRequest(engine, {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "kiku_verify",
          arguments: { url: `http://127.0.0.1:${server.port}/stale`, viewports: ["1280x800"] },
        },
      });
      const staleReport = (staleVerify.result as { structuredContent: { violations: OracleViolation[] } })
        .structuredContent;
      const staleV = staleReport.violations.find((v) => v.code === "MISSING_ACCESSIBLE_NAME")!;
      const beforeStaleDisk = readFileSync(staleHtmlPath, "utf8");

      const rollbackResp = await handleMcpRequest(engine, {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "kiku_propose_fix",
          arguments: { violationId: staleV.id, apply: true, verify: true },
        },
      });
      expect((rollbackResp.result as { isError?: boolean }).isError).toBeUndefined();
      const rollbackData = (rollbackResp.result as { structuredContent: RuntimeFixProposal }).structuredContent;
      expect(rollbackData.applied).toBe(false);
      expect(rollbackData.verification?.verified).toBe(false);
      expect(rollbackData.verification?.rolledBack).toBe(true);
      expect(rollbackData.verification?.fixed).toBe(false);
      expect(readFileSync(staleHtmlPath, "utf8")).toBe(beforeStaleDisk);
    } finally {
      process.chdir(prevCwd);
      await engine.close();
      server.stop(true);
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 30_000);
});
