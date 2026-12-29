import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { handleMcpRequest } from "../src/mcp.ts";
import { KikuOracleEngine } from "../src/oracle.ts";
import { reportChecks } from "../src/oracle-delta.ts";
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

      // 3. Invalid / whitespace / cross-route verification URLs fail BEFORE writing anything to disk
      const emptyUrlResp = await handleMcpRequest(engine, {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "kiku_propose_fix",
          arguments: { violationId: staleV.id, apply: true, verify: true, url: "   " },
        },
      });
      expect((emptyUrlResp.result as { isError?: boolean }).isError).toBe(true);
      expect(readFileSync(staleHtmlPath, "utf8")).toBe(beforeStaleDisk);

      const otherRouteResp = await handleMcpRequest(engine, {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: {
          name: "kiku_propose_fix",
          arguments: { violationId: staleV.id, apply: true, verify: true, url: `http://127.0.0.1:${server.port}/other` },
        },
      });
      expect((otherRouteResp.result as { isError?: boolean }).isError).toBe(true);
      expect(readFileSync(staleHtmlPath, "utf8")).toBe(beforeStaleDisk);
    } finally {
      process.chdir(prevCwd);
      await engine.close();
      server.stop(true);
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 30_000);

  test("MCP kiku_propose_fix verify:true replays original storageStatePath on authenticated routes", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "kiku-auth-verify-"));
    const prevCwd = process.cwd();
    const authHtmlPath = join(tmpDir, "private.html");
    const storagePath = join(tmpDir, "auth.json");
    const privateMarkup = [
      '<!doctype html><html lang="en"><head><title>Private</title><style>',
      "body { margin: 24px; background: #ffffff; color: #111111; font-family: system-ui, sans-serif; }",
      "button { min-width: 48px; min-height: 48px; background: #111111; color: #ffffff; border: 1px solid #111111; }",
      "button:focus-visible { outline: 3px solid #1d4ed8; outline-offset: 2px; }",
      "</style></head><body><main><h1>Private Workspace</h1>",
      '<button id="secret-action" type="button" data-kiku-src="private.html:6"><svg width="16" height="16" aria-hidden="true"></svg></button>',
      "</main></body></html>",
    ].join("\n");
    writeFileSync(authHtmlPath, privateMarkup, "utf8");

    let authRequests = 0;
    let anonRequests = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const cookie = req.headers.get("cookie") ?? "";
        if (!cookie.includes("session=ok")) {
          anonRequests++;
          // Anonymous view is clean HTTP 200 login screen (would falsely look "fixed" if auth cookie were dropped!)
          return new Response(
            '<!doctype html><html lang="en"><head><title>Login</title></head><body><main><h1>Sign in</h1></main></body></html>',
            { headers: { "content-type": "text/html; charset=utf-8" } }
          );
        }
        authRequests++;
        return new Response(readFileSync(authHtmlPath, "utf8"), {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
    });
    writeFileSync(
      storagePath,
      JSON.stringify({
        cookies: [
          {
            name: "session",
            value: "ok",
            domain: "127.0.0.1",
            path: "/",
            expires: -1,
            httpOnly: false,
            secure: false,
            sameSite: "Lax",
          },
        ],
        origins: [],
      }),
      "utf8"
    );

    const engine = new KikuOracleEngine();
    try {
      process.chdir(tmpDir);
      const url = `http://127.0.0.1:${server.port}/private`;
      const initial = await engine.verify({ url, viewports: ["1280x800"], storageStatePath: storagePath });
      const missingName = initial.violations.find((v) => v.code === "MISSING_ACCESSIBLE_NAME");
      expect(missingName).toBeDefined();

      const resp = await handleMcpRequest(engine, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "kiku_propose_fix",
          arguments: { violationId: missingName!.id, apply: true, verify: true },
        },
      });
      expect((resp.result as { isError?: boolean }).isError).toBeUndefined();
      const data = (resp.result as { structuredContent: RuntimeFixProposal }).structuredContent;
      expect(data.applied).toBe(true);
      expect(data.verification?.verified).toBe(true);
      expect(data.verification?.rolledBack).toBe(false);
      expect(authRequests).toBeGreaterThanOrEqual(2);
      expect(anonRequests).toBe(0);
      expect(readFileSync(authHtmlPath, "utf8")).toContain('aria-label="Secret Action"');
    } finally {
      process.chdir(prevCwd);
      await engine.close();
      server.stop(true);
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 30_000);
});

test("interaction proposals target the observed handler and recheck the same interaction without source", () => {
  const cases: [OracleViolation["code"], OracleViolation["measured"], RegExp][] = [
    ["MODAL_SCROLL_BLOCKED", { axis: "y" }, /touchmove.*preventDefault\(\).*background/],
    ["FOCUS_NOT_MOVED_IN", {}, /focus.*inside/i],
    ["FOCUS_TRAP_ESCAPE", { direction: "backward" }, /Shift\+Tab.*first.*last/],
    ["ESCAPE_NOT_CLOSED", {}, /Escape.*topmost/],
    ["FOCUS_NOT_RESTORED", {}, /opener.*focus\(\)/],
    ["KEYBOARD_NAV_BROKEN", { key: "Home", role: "combobox" }, /Home.*preventDefault\(\).*caret/],
    ["KEYBOARD_NAV_BROKEN", { key: "End", role: "combobox" }, /End.*preventDefault\(\).*caret/],
    ["KEYBOARD_NAV_BROKEN", { key: "Home", role: "tab" }, /first tab/],
    ["KEYBOARD_NAV_BROKEN", { key: "typeahead", hiddenPrefix: 1 }, /typeahead.*aria-hidden/],
    ["KEYBOARD_NAV_BROKEN", { key: "ArrowDown", pointerOverride: 1 }, /pointerenter.*pointer moves/],
    ["KEYBOARD_NAV_BROKEN", { key: "Tab", focusLost: 1 }, /focus.*popover.*guard/],
    ["KEYBOARD_NAV_BROKEN", { key: "Tab", defaultPrevented: 1 }, /Tab.*preventDefault\(\)/],
  ];
  for (const [code, measured, hint] of cases) {
    const { proposal, updatedSource } = proposeRuntimeFixFromText({
      violation: makeViolation(code, { measured }), filePath: null, line: null, sourceText: null,
    });
    expect(proposal).toMatchObject({ patchAvailable: false, applied: false, confidence: "manual" });
    expect(updatedSource).toBeNull();
    expect(proposal.suggestedActions.join(" ")).toMatch(hint);
    expect(proposal.nextStep).toContain("--before-url");
    expect(proposal.nextStep).toContain("{ recheck }");
    if (code === "MODAL_SCROLL_BLOCKED") {
      expect(proposal.nextStep).toContain("--emulate-iphone");
      expect(proposal.nextStep).toContain("emulateIPhone: true");
    }
  }
});

test("only a matching, complete role button can be converted to a native button", () => {
  const propose = (sourceText: string, tag = "div") => proposeRuntimeFixFromText({
    violation: makeViolation("KEYBOARD_NAV_BROKEN", { measured: { key: "Enter/Space", role: "button", tag } }),
    filePath: "Card.tsx", line: 1, sourceText,
  });
  for (const tag of ["div", "span"]) {
    const source = `  <${tag} role="button" id="target-el" onClick={save}>Save</${tag}>`;
    const result = propose(source, tag);
    expect(result.proposal).toMatchObject({ applied: false, patchAvailable: true });
    expect(result.updatedSource).toBe('  <button type="button" id="target-el" onClick={save}>Save</button>');
    expect(result.proposal.nextStep).toContain("--before-url");
  }
  const trigger = '<div id="target-el" role="button" tabIndex={0} aria-haspopup="dialog" onClick={show}>Open</div>';
  expect(propose(trigger).updatedSource).toBe('<button type="button" id="target-el" tabIndex={0} aria-haspopup="dialog" onClick={show}>Open</button>');
  for (const attr of ['href="/"', 'type="submit"', "disabled", 'aria-disabled="true"', "inert", "{...props}",
    "onKeyDown={open}", 'role="button"', 'tabIndex="-1"', 'title=" role=button "']) {
    expect(propose(`<div id="target-el" role="button" ${attr}>Save</div>`).updatedSource).toBeNull();
  }
  for (const source of [
    '<div id="other" role="button">Save</div>', '<div id="target-el" role="button">Save</span>',
    '<div id="target-el" role="button">\nSave\n</div>', '<div id="target-el" role="button"><a>Save</a></div>',
    '<div id="target-el" role="button">Save</div><span/>', '<div id="target-el" data-role="button">Save</div>',
    '<span id="target-el" role="button">Save</span>',
  ]) expect(propose(source).proposal).toMatchObject({ patchAvailable: false, confidence: "manual" });
});

describe("native button conversion context", () => {
  const target = '<div id="target-el" role="button">Save</div>';
  const violation = makeViolation("KEYBOARD_NAV_BROKEN", { measured: { key: "Enter/Space", role: "button", tag: "div" } });
  for (const [open, close] of [
    ["<button>", "</button>"], ['<a href="/x">', "</a>"], ["{/*", "*/}"], ["/*", "*/"], ["<!--", "-->"],
    ["<button>{/* </button> */}", "</button>"], ['<a title=">" href="/x">', "</a>"],
  ] as const) {
    test(`refuses a target within ${open}`, () => {
      const result = proposeRuntimeFixFromText({
        violation, filePath: open === "<!--" ? "Card.html" : "Card.tsx", line: 2,
        sourceText: [open, target, close].join("\n"),
      });
      expect(result.proposal).toMatchObject({ applied: false, patchAvailable: false, confidence: "manual" });
      expect(result.updatedSource).toBeNull();
    });
  }
  test("allows a sibling after closed comments and closed or self-closing controls", () => {
    const prefix = '<><button>Other</button> <a href="/x">Link</a> {/* <button> */} <button onClick={() => save()} /> <a />\n';
    const result = proposeRuntimeFixFromText({ violation, filePath: "Card.tsx", line: 2, sourceText: prefix + target + "\n</>" });
    expect(result.proposal).toMatchObject({ applied: false, patchAvailable: true });
    expect(result.updatedSource).toBe(prefix + '<button type="button" id="target-el">Save</button>\n</>');
  });
});

describe("keyboard patch context", () => {
  const button = '<div id="target-el" role="button">Save</div>';
  const listbox = '<div id="lst" role="listbox" inert>';
  const convert = makeViolation("KEYBOARD_NAV_BROKEN", { measured: { key: "Enter/Space", role: "button", tag: "div" } });
  const removeInert = makeViolation("KEYBOARD_NAV_BROKEN", {
    target: { selector: "#lst", role: "listbox", textPreview: "Opts", sourceHint: null, classes: [] },
    measured: { key: "Tab", role: "listbox", inert: 1 },
  });

  for (const [ext, prefix, suffix] of [
    ["js", "/*", "*/"], ["js", "<button>{/* </button> */}", "</button>"],
    ["mjs", "/*", "*/"], ["cjs", "const example = `", "`;"],
    ["tsx", "<>{/* ", "</>"], ["jsx", "<button><span></button>;", ""],
    ["html", "<my-control>", "</my-control>"], ["html", "<x-one></x-two>", ""],
    ["html", "<![CDATA[", "]]>"], ["html", "<plaintext>", ""], ["html", "<noscript>", "</noscript>"],
  ] as const) {
    test(`refuses a button in Card.${ext} after ${prefix}`, () => {
      const result = proposeRuntimeFixFromText({
        violation: convert, filePath: `Card.${ext}`, line: 2, sourceText: [prefix, button, suffix].join("\n"),
      });
      expect(result.proposal).toMatchObject({ patchAvailable: false, applied: false });
      expect(result.updatedSource).toBeNull();
    });
  }

  for (const ext of ["ts", "mts", "cts", "astro", "mdx", "md", "vue", "svelte", "unknown"]) {
    test(`refuses JSX keyboard patches in .${ext}`, () => {
      for (const [violation, sourceText] of [[convert, button], [removeInert, listbox + "\n</div>"]] as const) {
        const result = proposeRuntimeFixFromText({ violation, filePath: `View.${ext}`, line: 1, sourceText });
        expect(result.proposal).toMatchObject({ patchAvailable: false, applied: false });
        expect(result.updatedSource).toBeNull();
      }
    });
  }

  for (const name of ["Button", "A", "Link", "UI.Button", "my-control"]) {
    test(`refuses a button beneath an opaque <${name}> ancestor`, () => {
      const result = proposeRuntimeFixFromText({
        violation: convert, filePath: "Card.tsx", line: 2,
        sourceText: `<${name}><section>\n${button}\n</section></${name}>`,
      });
      expect(result.proposal).toMatchObject({ patchAvailable: false, applied: false });
      expect(result.updatedSource).toBeNull();
    });
  }

  for (const [name, prop] of [
    ["Button", "icon"], ["button", "children"], ["a", "children"],
    ["A", "icon"], ["UI.Button", "icon"], ["my-control", "slot"],
  ] as const) {
    test(`refuses button conversion in a self-closing <${name}> prop`, () => {
      const result = proposeRuntimeFixFromText({
        violation: convert, filePath: "Card.tsx", line: 2,
        sourceText: `<${name} ${prop}={(\n${button}\n)} />`,
      });
      expect(result.proposal).toMatchObject({ patchAvailable: false, applied: false });
      expect(result.updatedSource).toBeNull();
    });
  }

  test("allows button conversion in a self-closing <section> prop", () => {
    const result = proposeRuntimeFixFromText({
      violation: convert, filePath: "Card.tsx", line: 2,
      sourceText: `<section header={(\n${button}\n)} />`,
    });
    expect(result.proposal).toMatchObject({ patchAvailable: true, applied: false });
    expect(result.updatedSource).toBe('<section header={(\n<button type="button" id="target-el">Save</button>\n)} />');
  });

  for (const [name, prop] of [["Button", "icon"], ["button", "children"]] as const) {
    test(`MCP apply leaves a self-closing <${name}> prop unchanged`, async () => {
      const source = `<${name} ${prop}={(\n<div id="t" role="button">Save</div>\n)} />`;
      const dir = mkdtempSync(join(process.cwd(), "kiku-ancestor-"));
      const file = join(dir, "Card.tsx");
      const engine = new KikuOracleEngine();
      engine.getCachedViolation = () => ({ ...convert, target: { ...convert.target, selector: "#t" } });
      try {
        writeFileSync(file, source);
        const response = await handleMcpRequest(engine, {
          jsonrpc: "2.0", id: 1, method: "tools/call",
          params: { name: "kiku_propose_fix", arguments: { violationId: convert.id, filePath: file, line: 2, apply: true } },
        });
        expect(response.result).toMatchObject({ structuredContent: { patchAvailable: false, applied: false } });
        expect(readFileSync(file, "utf8")).toBe(source);
      } finally {
        rmSync(dir, { recursive: true, force: true });
        await engine.close();
      }
    });
  }

  for (const [filePath, violation, target] of [
    ["Card.js", convert, '<div id="t" role="button">Save</div>'],
    ["Options.js", removeInert, listbox + "\n</div>"],
  ] as const) {
    test(`MCP apply leaves commented markup in ${filePath} unchanged`, async () => {
      const source = `/*\n${target}\n*/`;
      const dir = mkdtempSync(join(process.cwd(), "kiku-comment-"));
      const file = join(dir, filePath);
      const engine = new KikuOracleEngine();
      engine.getCachedViolation = () => ({
        ...violation, target: { ...violation.target, selector: filePath === "Card.js" ? "#t" : "#lst" },
      });
      try {
        writeFileSync(file, source);
        const response = await handleMcpRequest(engine, {
          jsonrpc: "2.0", id: 1, method: "tools/call",
          params: { name: "kiku_propose_fix", arguments: { violationId: violation.id, filePath: file, line: 2, apply: true } },
        });
        expect(response.result).toMatchObject({ structuredContent: { patchAvailable: false, applied: false } });
        expect(readFileSync(file, "utf8")).toBe(source);
      } finally {
        rmSync(dir, { recursive: true, force: true });
        await engine.close();
      }
    });
  }

  const htmlCases = [
    ["<button><iframe></button></iframe>", false], ["<button><xmp></button></xmp>", false],
    ["<!--><button><!-- -->", false], ["<!---><button><!-- -->", false],
    ["<!-- a --!><button><!-- b -->", false], ["<button><? </button> ?>", false],
    ["<iframe><button></iframe>", true], ["<xmp><button></xmp>", true],
    ["<? <button> ?>", true], ["<!foo <button> >", true], ["</1 <button> >", true],
    ['<iframe><a></IFRAME data-end="> <button>">', true],
  ] as const;

  for (const [prefix, safe] of htmlCases) {
    test(`HTML ${safe ? "allows" : "refuses"} button conversion after ${prefix}`, () => {
      const result = proposeRuntimeFixFromText({
        violation: convert, filePath: "Card.html", line: 2, sourceText: prefix + "\n" + button,
      });
      expect(result.proposal).toMatchObject({ patchAvailable: safe, applied: false });
      expect(result.updatedSource).toBe(safe ? prefix + '\n<button type="button" id="target-el">Save</button>' : null);
    });
  }

  test("HTML button proposals agree with Chromium DOMParser on comment and raw text boundaries", async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const sources = htmlCases.map(([prefix]) => prefix + "\n" + button);
      const safe = await page.evaluate(inputs => inputs.map(html => {
        const el = new DOMParser().parseFromString(html, "text/html").getElementById("target-el");
        return !!el && !el.closest("button, a");
      }), sources);
      expect(safe).toEqual(htmlCases.map(([, expected]) => expected));
      expect(sources.map(sourceText => proposeRuntimeFixFromText({
        violation: convert, filePath: "Card.html", line: 2, sourceText,
      }).proposal.patchAvailable)).toEqual(safe);
    } finally {
      await browser.close();
    }
  }, 15_000);

  for (const [ext, prefix, suffix] of [
    ["tsx", '<><input accept="image/*" /><button>{/* c */}', "</button></>"],
    ["tsx", '<><input accept="image/*" /><a>{/* c */}', "</a></>"],
    ["tsx", 'const glob = "src/*"; const view = <button>{/* c */}', "</button>"],
    ["tsx", "// src/*\nconst view = <button>{/* c */}", "</button>"],
    ["tsx", 'const marker = "<!--"; const view = <button>{"-->"}', "</button>"],
    ["tsx", '<button>{"</button>"}', "</button>"],
    ["html", "<a href=/docs/>", "</a>"],
    ["html", "<button />", "</button>"],
    ["html", '<input accept="image/*"><button><style>/* c */</style>', "</button>"],
  ] as const) {
    test(`refuses a nested button after ${prefix}`, () => {
      const result = proposeRuntimeFixFromText({
        violation: convert, filePath: `Card.${ext}`, line: prefix.split("\n").length + 1,
        sourceText: [prefix, button, suffix].join("\n"),
      });
      expect(result.proposal).toMatchObject({ applied: false, patchAvailable: false });
      expect(result.updatedSource).toBeNull();
    });
  }

  for (const [ext, prefix, suffix] of [
    ["js", "const view = <section>\n", "\n</section>;"],
    ["mjs", "export default (\n", "\n);"],
    ["cjs", "module.exports = (\n", "\n);"],
    ["htm", "<!DOCTYPE html><my-control></my-control>\n", ""],
    ["tsx", '<><input accept="image/*" />\n', "\n</>"],
    ["tsx", "function f<A>(x: A) { return x; }\r\nconst view = (\n", "\r\n);"],
    ["jsx", "<><button>Other</button><a>Link</a>\r\n", "\r\n</>"],
    ["html", '<input accept="image/*"><button>Other</button><a>Link</a>\n', ""],
    ["html", `<div title='> <a>' data-note="<button>"></div><STYLE>/* <a> */</STYLE >\n`, ""],
  ] as const) {
    test(`allows a sibling after ${prefix.trim()}`, () => {
      const result = proposeRuntimeFixFromText({
        violation: convert, filePath: `Card.${ext}`, line: prefix.split("\n").length,
        sourceText: prefix + "  " + button + suffix,
      });
      expect(result.proposal).toMatchObject({ applied: false, patchAvailable: true });
      expect(result.updatedSource).toBe(prefix + '  <button type="button" id="target-el">Save</button>' + suffix);
    });
  }

  test("preserves an inline JSX click handler when converting the button", () => {
    const result = proposeRuntimeFixFromText({
      violation: convert, filePath: "Card.tsx", line: 1,
      sourceText: '<div id="target-el" role="button" onClick={() => setOpen(true)}>Save</div>',
    });
    expect(result.proposal).toMatchObject({ applied: false, patchAvailable: true });
    expect(result.updatedSource).toBe('<button type="button" id="target-el" onClick={() => setOpen(true)}>Save</button>');
  });

  for (const [ext, open, close] of [
    ["js", "/*", "*/"], ["html", "<iframe>", "</iframe>"], ["html", "<xmp>", "</xmp>"],
    ["html", "<noembed>", "</noembed>"], ["html", "<noframes>", "</noframes>"],
    ["html", "<![CDATA[", "]]>"], ["html", "<?", "?>"], ["html", "<!foo", ">"],
    ["html", "<plaintext>", ""], ["html", "<noscript>", "</noscript>"],
    ["tsx", "<>{/*", "*/}</>"], ["html", "<!--", "-->"],
    ["tsx", "const example = `", "`;"], ["jsx", "/*", "*/"],
    ["html", "<script>", "</script>"], ["html", "<STYLE>", "</style>"],
    ["html", "<textarea>", "</textarea>"], ["html", "<title>", "</title>"],
    ["html", "<div title='", "'></div>"],
  ] as const) {
    test(`keeps inert on listbox text inside ${open} in ${ext}`, () => {
      const result = proposeRuntimeFixFromText({
        violation: removeInert, filePath: `Options.${ext}`, line: 2,
        sourceText: [open, listbox, "</div>", close].join("\r\n"),
      });
      expect(result.proposal).toMatchObject({ applied: false, patchAvailable: false });
      expect(result.updatedSource).toBeNull();
    });
  }

  for (const ext of ["js", "jsx", "tsx", "html"]) {
    test(`removes inert from a live listbox in ${ext}`, () => {
      const sourceText = listbox + "\n</div>";
      const result = proposeRuntimeFixFromText({ violation: removeInert, filePath: `Options.${ext}`, line: 1, sourceText });
      expect(result.proposal).toMatchObject({ patchAvailable: true, applied: false });
      expect(result.updatedSource).toBe(sourceText.replace(" inert>", ">"));
    });
  }

  for (const [ext, prefix, tab] of [
    ["tsx", "const view = (", "tabIndex={0}"],
    ["html", '<script>"<button>"</script><!-- example -->', 'tabindex="0"'],
  ] as const) {
    test(`removes inert from a real CRLF listbox in ${ext}`, () => {
      const sourceText = `${prefix}\r\n  <ul id="lst" role="listbox" ${tab} inert>\r\n  </ul>\r\n${ext === "tsx" ? ");" : ""}`;
      const result = proposeRuntimeFixFromText({ violation: removeInert, filePath: `Options.${ext}`, line: 2, sourceText });
      expect(result.proposal).toMatchObject({ applied: false, patchAvailable: true });
      expect(result.updatedSource).toBe(sourceText.replace(" inert>", ">"));
    });
  }
});

test("listbox proposals preserve zero tab stops and reject unrelated attributes or evidence", () => {
  const propose = (sourceText: string, code: OracleViolation["code"] = "KEYBOARD_NAV_BROKEN") =>
    proposeRuntimeFixFromText({
      violation: makeViolation(code, {
        target: { selector: "#lst", role: "listbox", textPreview: "Opts", sourceHint: null, classes: [] },
        measured: { key: "Tab", role: "listbox", inert: 1 },
      }),
      filePath: "Options.tsx", line: 1, sourceText,
    });
  for (const attr of ["tabIndex={1}", 'tabIndex="1"', 'href="/x"', 'tabIndex={0} href="/x"']) {
    expect(propose(`<div id="lst" role="listbox" ${attr} inert>\n</div>`).updatedSource).toBeNull();
  }
  for (const tag of ["div", "ul", "ol"]) {
    for (const attr of ["tabIndex={0}", 'tabIndex="0"', "tabIndex='0'"]) {
      const opening = `<${tag} id="lst" role="listbox" ${attr} aria-label="Opts"`;
      const source = opening + ` inert>\n</${tag}>`;
      expect(propose(source, "OVERLAY_OCCLUDED").proposal.patchAvailable).toBe(false);
      const result = propose(source);
      expect(result.proposal).toMatchObject({ applied: false, patchAvailable: true });
      expect(result.updatedSource).toBe(opening + `>\n</${tag}>`);
    }
  }
});

test("Chromium verifies the proposed listbox repair against the measured Tab failure", async () => {
  const opening = '<div id="lst" role="listbox" tabindex="0" aria-label="Opts" inert>';
  let html = `<!doctype html><style>button,[role=option]{min-width:70px;min-height:48px}</style>
    <button type="button" id="open" aria-haspopup="listbox" aria-controls="lst" aria-expanded="false">Options</button>
    <section hidden>
      ${opening}
        <div id="one" role="option">One</div><div id="two" role="option">Two</div>
      </div>
    </section>
    <button id="next">Next</button>
    <script>
      const trigger = document.querySelector("#open"), list = document.querySelector("#lst");
      const group = list.parentElement;
      function toggle(show) {
        group.hidden = !show;
        trigger.setAttribute("aria-expanded", String(show));
        list.setAttribute("aria-activedescendant", "one");
        (show ? list : trigger).focus();
      }
      trigger.onclick = () => toggle(group.hidden);
      trigger.onkeydown = e => {
        if (e.key === "ArrowDown") { e.preventDefault(); toggle(true); }
      };
      list.onkeydown = e => {
        if (e.key === "ArrowDown") { e.preventDefault(); list.setAttribute("aria-activedescendant", "two"); }
        if (e.key === "Escape") { e.preventDefault(); toggle(false); }
        if (e.key === "Tab") { e.preventDefault(); toggle(false); document.querySelector("#next").focus(); }
      };
    </script>`;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0,
    fetch: () => new Response(html, { headers: { "content-type": "text/html" } }) });
  const engine = new KikuOracleEngine();
  const options = { url: server.url.href, browser: "chromium", targetSelector: "#open", viewports: ["900x700"], timeoutBudgetMs: 7000 } as const;
  try {
    const previousReport = await engine.verify(options);
    expect(previousReport.partial).toBe(false);
    expect(previousReport.violations).toHaveLength(1);
    const violation = previousReport.violations[0]!;
    expect(violation).toMatchObject({
      code: "KEYBOARD_NAV_BROKEN", target: { selector: "#lst" }, measured: { key: "Tab", role: "listbox", inert: 1 },
    });
    const result = proposeRuntimeFixFromText({
      violation, filePath: "Options.html", line: html.split("\n").findIndex(line => line.includes(opening)) + 1, sourceText: html,
    });
    expect(result.proposal).toMatchObject({ patchAvailable: true, applied: false });
    expect(result.updatedSource).toBe(html.replace(" inert>", ">"));
    html = result.updatedSource!;
    const { scope, failed } = reportChecks.get(previousReport)!;
    const repaired = await engine.verify(options, { scope, failed, ids: [violation.id] });
    expect(repaired.partial).toBe(false);
    expect(repaired.violations).toEqual([]);
    expect(repaired.delta).toEqual({ fixed: [violation.id], remaining: [], newlyIntroduced: [] });
  } finally {
    await server.stop(true);
    await engine.close();
  }
}, 30_000);

test("only remove bare inert on the exact listbox with measured Tab obstruction", () => {
  const propose = (sourceText: string, inert = 1) => proposeRuntimeFixFromText({
    violation: makeViolation("KEYBOARD_NAV_BROKEN", { measured: { key: "Tab", role: "listbox", inert } }),
    filePath: "Options.html", line: 1, sourceText,
  });
  const source = '<div id="target-el" role="listbox" inert>';
  expect(propose(source).updatedSource).toBe('<div id="target-el" role="listbox">');
  expect(propose(source).proposal.applied).toBe(false);
  expect(propose(source, 0).updatedSource).toBeNull();
  for (const attr of ['inert="false"', 'data-inert', 'inert={busy}', 'aria-label="a inert b"', 'inert inert', 'inert {...props}']) {
    expect(propose(source.replace(" inert>", " " + attr + ">")).updatedSource).toBeNull();
  }
  expect(propose(source.replace("target-el", "other")).updatedSource).toBeNull();
  expect(propose("<div>" + source).updatedSource).toBeNull();
});
