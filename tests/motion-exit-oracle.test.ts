import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { type Browser, type BrowserContext, chromium, firefox, type Page, webkit } from "playwright-core";
import { BROWSER_PROBE_SCRIPT } from "../src/browser-probe.ts";
import { chromiumSandboxOptions, KikuOracleEngine, resolveBrowserExecutable } from "../src/oracle.ts";
import type { KikuOracleReport } from "../src/types.ts";

type EscapeRegion = "timely" | "late" | "no-motion";
type EscapeReport = Pick<KikuOracleReport, "violations" | "partial" | "partialReasons">;
type EscapeSnapshot = { stillOpen?: boolean; capReason?: string };

// Record the DOM change synchronously. A mutation observer may run after a fixture's stall.
const escapeClock = `<script>
  window.addEventListener("keydown", e => {
    if (e.key !== "Escape") return;
    const keyAt = performance.now();
    console.debug("fixture-escape");
    window.recordClose = () => {
      const elapsed = performance.now() - keyAt;
      delete window.recordClose;
      console.debug("fixture-close=" + elapsed);
    };
  }, true);
</script>`;

async function timedEscape<T extends EscapeReport | EscapeSnapshot>(
  engine: KikuOracleEngine, intended: EscapeRegion | "delayed-observer", document: string,
  run: (measured: string, attempt: number) => Promise<T>,
) {
  const history: string[] = [];
  const limit = 6;
  // A stationary or clipped effect earns only the initial 120ms grace.
  const cap = intended === "no-motion" ? 120 : 350;
  const target = intended === "no-motion" ? "late" : intended === "delayed-observer" ? "timely" : intended;
  const margin = 15;
  const measured = document.replace("</title>", "</title>" + escapeClock);
  for (let attempt = 1; attempt <= limit; attempt++) {
    const browser = await engine.ensureBrowser() as Browser;
    let keys = 0;
    let closeDelta = Infinity;
    const observe = (context: BrowserContext) => context.on("console", message => {
      const text = message.text();
      if (text === "fixture-escape") keys++;
      if (text.startsWith("fixture-close=")) closeDelta = Number(text.slice("fixture-close=".length));
    });
    browser.on("context", observe);
    let result: T;
    try {
      result = await run(measured, attempt);
    } finally {
      browser.off("context", observe);
    }
    const codes = "violations" in result ? result.violations.map(v => v.code) : [];
    const error = "violations" in result ? codes.includes("ESCAPE_NOT_CLOSED") : result.stillOpen;
    const partial = "partial" in result ? result.partial : Boolean(result.capReason);
    const reasons = "partial" in result ? result.partialReasons : [result.capReason];
    const region = closeDelta <= cap - margin ? "timely" : closeDelta >= cap + margin ? "late" : "boundary";
    history.push(JSON.stringify({ keys, closeDelta: !keys ? "no key" : closeDelta === Infinity ? "never" : closeDelta,
      codes, error, partial, reasons }));
    const evidence = history.join("\n");
    if (keys || !partial) {
      expect(keys, evidence).toBe(1);
      if (region === "timely" && error) throw new Error("S1: false Escape error\n" + evidence);
      if (region === "late" && !error && !(partial && reasons?.some(r => r?.startsWith("escape-")))) {
        throw new Error("S2: false Escape pass\n" + evidence);
      }
      // Only the observer-stall controls require the exact timeout, checked by the caller.
      if (region === target && (intended === "delayed-observer" || !partial)) return result;
    }
    if (attempt < limit && process.env.KIKU_ESCAPE_CENSUS) console.error("kiku-escape-retry");
  }
  throw new Error(`No complete ${intended} Escape observation in ${limit} attempts\n${history.join("\n")}`);
}

const html = (body: string, css = "", script = "") => `<!doctype html><html lang="en">
<meta charset="utf-8"><title>Motion oracle</title><style>
  body { margin: 24px; background: white; color: #18181b; font: 16px system-ui; }
  button { min-height: 44px; padding: 8px 16px; background: white; color: #18181b; border: 1px solid #18181b; }
  button:focus-visible { outline: 2px solid #1d4ed8; outline-offset: 2px; }
  .tile { display: inline-block; width: 40px; height: 40px; background: #1d4ed8; }
  @keyframes spin { to { transform: rotate(1turn); } }
  @keyframes exit { to { transform: translateX(12px); } }
  ${css}
</style><main><h1>Motion oracle</h1>${body}</main><script>${script}</script></html>`;

function dialog(exit: string, panelContent = "", css = "") {
  return html(`
    <button id="trigger" aria-haspopup="dialog" aria-controls="panel" aria-expanded="false">Details</button>
    <div id="panel" role="dialog" aria-label="Details" aria-modal="true" hidden>
      <button id="inside">Continue</button>${panelContent}
    </div>`, `#panel { position: fixed; inset: 120px auto auto 32px; padding: 20px; background: white; } ${css}`, `
    const trigger = document.querySelector('#trigger');
    const panel = document.querySelector('#panel');
    trigger.onclick = () => { trigger.setAttribute('aria-expanded', 'true'); panel.hidden = false; panel.firstElementChild.focus(); };
    function close(restore = true) { panel.remove(); window.recordClose?.(); trigger.setAttribute('aria-expanded', 'false'); if (restore) trigger.focus(); }
    addEventListener('keydown', (e) => { if (e.key === 'Escape' && panel.isConnected && !panel.hidden) { ${exit} } });
  `);
}

// Hold every frame requested after Escape, regardless of which observer requests it first.
const stallEscapeFrames = `
  const raf = window.requestAnimationFrame;
  const held = [];
  window.requestAnimationFrame = fn => -held.push(fn);
  setTimeout(() => {
    window.requestAnimationFrame = raf;
    for (const fn of held) raf.call(window, fn);
  }, 250);
`;

// End on schedule even if frames stall. Only the browser's finished promise can close the dialog.
function closeAtAnimationEnd(animation: string, closeCall = "close()") {
  return `
    const exit = ${animation};
    const remaining = Math.max(
      0,
      Number(exit.effect.getComputedTiming().endTime) - (typeof exit.currentTime === 'number' ? exit.currentTime : 0),
    );
    const timer = setTimeout(() => {
      if (exit.playState === 'running') exit.finish();
    }, remaining);
    exit.finished.then(() => { clearTimeout(timer); ${closeCall}; });
  `;
}

// Finish still-running CSS exits on schedule if frames stall; only animationend/transitionend can close the overlay.
function finishRunningExits(root: string, delayMs: number) {
  return `
    setTimeout(() => {
      const target = ${root};
      if (!target || !target.isConnected) return;
      for (const anim of target.getAnimations({ subtree: true })) {
        if (anim.playState === 'running') anim.finish();
      }
    }, ${delayMs});
  `;
}

const coldShadowExit = closeAtAnimationEnd(
  "panel.querySelector('.cold-sh').animate([{ opacity: 1 }, { opacity: 0.2 }], 180)",
);

for (const browser of ["chromium", "webkit"] as const) {
  const suite = browser === "webkit" && process.env.CI_ALL_ENGINES !== "1" && !existsSync(webkit.executablePath())
    ? describe.skip : describe;
  suite(`motion and Escape oracle (${browser})`, () => {
    const isMacWebKit = browser === "webkit" && process.platform === "darwin";
    const engine = new KikuOracleEngine({ browser });
    // Exercise port reuse on every run. Each independent document needs its
    // own route so the shared engine never rechecks a previous dialog here.
    const fixtures = new Map<string, string>();
    let nextFixture = 0;
    let server: ReturnType<typeof Bun.serve>;
    beforeAll(() => {
      server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
        const body = fixtures.get(new URL(req.url).pathname);
        if (body === undefined) return new Response(null, { status: 404 });
        return new Response(body, { headers: { "Content-Type": "text/html; charset=utf-8" } });
      } });
    });
    afterAll(async () => {
      await server.stop(true);
      await engine.close();
    });

    async function withIsolatedEngine(fn: (isolated: KikuOracleEngine) => Promise<void>) {
      await engine.close();
      const isolated = new KikuOracleEngine({ browser });
      try {
        await fn(isolated);
      } finally {
        await isolated.close();
      }
    }

    async function observeFixtureConsole(isolated: KikuOracleEngine, record: (text: string) => void) {
      const b = await isolated.ensureBrowser() as Browser;
      const newContext = b.newContext.bind(b);
      b.newContext = async options => {
        const ctx = await newContext(options);
        ctx.on("console", message => record(message.text()));
        return ctx;
      };
    }

    async function verifyFixture(document: string, viewports = ["1280x800"], timeoutBudgetMs = 10_000, fixtureEngine = engine) {
      const path = `/motion/${++nextFixture}`;
      fixtures.set(path, document);
      try {
        const report = await fixtureEngine.verify({ url: new URL(path, server.url).href, viewports, timeoutBudgetMs });
        expect(report.delta).toBeUndefined();
        return report;
      } finally {
        fixtures.delete(path);
        if (fixtureEngine === engine && nextFixture % 30 === 0) await engine.close();
      }
    }

    function motionFindings(report: KikuOracleReport) {
      return report.violations.filter(v =>
        v.code === "REDUCED_MOTION_IGNORED" || v.code === "ESCAPE_NOT_CLOSED" || v.code === "FOCUS_NOT_RESTORED");
    }

    async function verify(document: string, partialReason?: string) {
      const report = await verifyFixture(document);
      expect(report.partial, JSON.stringify(report.partialReasons)).toBe(Boolean(partialReason));
      if (partialReason) expect(report.partialReasons).toEqual([partialReason]);
      return motionFindings(report);
    }

    async function verifyExit(region: EscapeRegion, document: string) {
      const report = await timedEscape(engine, region, document, doc => verifyFixture(doc));
      return motionFindings(report);
    }

    test("flags active CSS and WAAPI once per visible element, including inside an open shadow root", async () => {
      const findings = await verify(html(`
        <div id="wheel" class="tile css"></div><div id="host"></div>
        <div data-kiku-ignore><div class="tile css" id="ignored"></div></div>
        <div style="opacity:0"><div class="tile css" id="hidden"></div></div>
        <div class="css" id="no-box" style="width:0;height:0"></div>
        <div class="tile css" id="paused" style="animation-play-state:paused"></div>`,
        `.css { animation: spin 1s linear infinite; }`, `
        const keyframes = [{ opacity: 1 }, { opacity: .8 }];
        const wheel = document.querySelector('#wheel');
        wheel.animate(keyframes, { duration: 90, iterations: Infinity });
        const root = document.querySelector('#host').attachShadow({ mode: 'open' });
        root.innerHTML = '<div id="waapi" style="width:40px;height:40px;background:blue"></div>';
        root.firstElementChild.animate(keyframes, { duration: 210, iterations: Infinity });
      `));
      expect(findings).toHaveLength(2);
      for (const [selector, durationMs, animationType] of [["#wheel", 1000, "css-animation"], ["#host >>> #waapi", 210, "waapi"]]) {
        expect(findings.find(v => v.target.selector === selector)).toMatchObject({
          code: "REDUCED_MOTION_IGNORED", severity: "warn", statePath: ["initial", "reduced-motion"], occurrences: 1,
          measured: { durationMs, maxAllowedMs: 16, animationType, infinite: 1 },
        });
      }
    }, 20_000);

    test("does not flag disabled CSS motion, static transitions, frozen playbackRate=0 WAAPI, zero-duration WAAPI, or finished one-shot entrances", async () => {
      expect(await verify(html(`
        <div class="tile compliant"></div><button type="button">Static transition</button>
        <div id="entrance" class="tile"></div>
        <div id="frozen" class="tile"></div>
        <div id="zero-waapi" class="tile"></div>`, `
        .compliant { animation: spin 1s linear infinite; }
        @media (prefers-reduced-motion: reduce) { .compliant { animation: none; } }
        button { transition: color 150ms; }
        #entrance { animation: spin 180ms -1s both; }
      `, `
        const frozen = document.querySelector('#frozen').animate([{ opacity: 1 }, { opacity: .5 }], { duration: 1000, iterations: Infinity });
        frozen.playbackRate = 0;
        document.querySelector('#zero-waapi').animate([{ opacity: 1 }, { opacity: .5 }], { duration: 0, iterations: Infinity });
      `))).toEqual([]);
    }, 20_000);

    test("flags a running finite keyframes animation and a real page transition after the media change", async () => {
      const findings = await verify(html('<div id="finite" class="tile"></div><div id="changing" class="tile"></div>', `
        #changing { transition: transform 800ms; }
        @media (prefers-reduced-motion: reduce) {
          #finite { animation: spin 700ms; }
          #changing { transform: translateX(10px); }
        }
      `));
      expect(findings).toHaveLength(2);
      expect(findings.find(v => v.target.selector === "#finite")?.measured).toEqual({
        animationType: "css-animation", durationMs: 700, maxAllowedMs: 16, infinite: 0,
      });
      expect(findings.find(v => v.target.selector === "#changing")?.measured).toEqual({
        animationType: "css-transition", durationMs: 800, maxAllowedMs: 16, infinite: 0,
      });
    });

    test("Kiku Reference cancels an already-running button transition when reduced motion is enabled", async () => {
      const css = readFileSync(new URL("../design-system/starter/kiku.css", import.meta.url), "utf8");
      const page = await (await engine.ensureBrowser<Browser>()).newPage({ reducedMotion: "no-preference" });
      try {
        await page.setContent(html('<button class="k-button">Exhibit</button>', css));
        const started = await page.locator("button").evaluate(button => {
          button.getBoundingClientRect();
          button.style.transform = "translateY(8px)";
          return button.getAnimations().some(a => a instanceof CSSTransition && a.playState === "running");
        });
        expect(started).toBe(true);
        await page.emulateMedia({ reducedMotion: "reduce" });
        expect(await page.locator("button").evaluate(button => ({
          property: getComputedStyle(button).transitionProperty,
          active: button.getAnimations().length,
        }))).toEqual({ property: "none", active: 0 });
      } finally {
        await page.close();
      }
    });

    for (const type of ["css-animation", "waapi", "css-transition"] as const) {
      test(`settles a 180ms ${type} exit and still reports reduced motion`, async () => {
        const findings = await verifyExit("timely", dialog(
          type === "waapi"
            ? closeAtAnimationEnd("panel.firstElementChild.animate([{opacity:1},{opacity:.5}], 180)")
            : type === "css-transition"
              ? `panel.firstElementChild.addEventListener('transitionend', () => close(), {once:true}); panel.setAttribute('data-closing', ''); ${finishRunningExits("panel", 180)}`
              : `panel.addEventListener('animationend', () => close(), {once:true}); panel.setAttribute('data-closing', ''); ${finishRunningExits("panel", 180)}`,
          "", type === "css-transition" ? "#panel button { transition: opacity 180ms; } #panel[data-closing] button { opacity:.5; }"
            : type === "css-animation" ? "#panel[data-closing] { animation: exit 180ms; }" : ""));
        expect(findings).toHaveLength(1);
        expect(findings[0]).toMatchObject({ code: "REDUCED_MOTION_IGNORED", severity: "warn",
          target: { selector: "#panel" }, measured: { durationMs: 180, maxAllowedMs: 16, animationType: type, infinite: 0 } });
      }, 20_000);
    }

    test("reports focus not restored even after Escape exit completes", async () => {
      const findings = await verifyExit("timely", dialog(`panel.firstElementChild.focus(); ${closeAtAnimationEnd("panel.animate([{opacity:1},{opacity:.5}], 180)", "close(false)")}`));
      expect(findings.map(v => v.code).sort()).toEqual(["FOCUS_NOT_RESTORED", "REDUCED_MOTION_IGNORED"]);
    }, 20_000);

    test("waits for focus when Escape has already made the still-mounted panel invisible", async () => {
      const findings = await verifyExit("timely", dialog(`
        panel.firstElementChild.focus();
        trigger.setAttribute('aria-expanded', 'false');
        panel.style.visibility = 'hidden'; window.recordClose?.();
        // Start on the first scan so the hidden exit cannot finish during the driver round trip.
        const animations = panel.getAnimations.bind(panel);
        panel.getAnimations = options => {
          delete panel.getAnimations;
          const exit = panel.animate([{opacity:1},{opacity:.5}], 180);
          exit.finished.then(() => close());
          setTimeout(() => exit.finish(), 0);
          return animations(options);
        };`));
      expect(findings.map(v => v.code)).toEqual(["REDUCED_MOTION_IGNORED"]);
      expect(findings[0]?.measured.durationMs).toBe(180);
    }, 20_000);

    test("does not report reduced motion or wait on a closing marker with only an inert static transition declaration", async () => {
      // Static transition: color 180ms on a [data-state="closed"] panel where Escape does not animate
      // color must NOT emit a false REDUCED_MOTION_IGNORED or mask a broken/delayed Escape teardown.
      const findings = await verifyExit("no-motion", dialog(`
        panel.setAttribute('data-state', 'closed');
        setTimeout(() => close(), 250);`, "", '#panel[data-state="closed"] { transition: color 180ms; }'));
      expect(findings.map(v => v.code)).toEqual(["ESCAPE_NOT_CLOSED"]);
    });

    test("settles a transition that starts on the animation frame after a closing marker is committed", async () => {
      const findings = await verifyExit("timely", dialog(`
        panel.setAttribute('data-ending-style', '');
        requestAnimationFrame(() => {
          panel.addEventListener('animationend', () => close(), {once:true});
          panel.classList.add('animating-out');
          ${finishRunningExits("panel", 180)}
        });`, "", "#panel.animating-out { animation: exit 180ms; }"));
      expect(findings.map(v => v.code)).toEqual(["REDUCED_MOTION_IGNORED"]);
      expect(findings[0]?.measured.durationMs).toBe(180);
    }, 20_000);

    test("does not wait for an infinite spinner inside an overlay whose Escape handler is broken", async () => {
      // Unrelated teardown inside the settling window would mask the broken handler if the spinner caused a wait.
      const findings = await verifyExit("no-motion", dialog("setTimeout(() => close(), 250);", '<div class="tile spinner"></div>',
        ".spinner { animation: spin 1s infinite linear; }"));
      expect(findings.map(v => v.code)).toEqual(["ESCAPE_NOT_CLOSED"]);
    });

    test("does not mistake a pre-existing finite entrance for an Escape exit", async () => {
      const findings = await verifyExit("no-motion", dialog("setTimeout(() => close(), 250);", '<div class="tile entrance"></div>',
        "#panel:not([hidden]) .entrance { animation: spin 2s linear; }"));
      expect(findings.map(v => v.code)).toEqual(["ESCAPE_NOT_CLOSED"]);
    });

    test("does not mask broken Escape closure with a stationary no-op WAAPI animation (opacity: 1 -> 1 or translateX(0px) -> translateX(0%))", async () => {
      for (const animJs of [
        "panel.firstElementChild.animate([{ opacity: 1 }, { opacity: 1 }], 300);",
        "panel.firstElementChild.animate([{ transform: 'translateX(0px)' }, { transform: 'translateX(0%)' }], 300);",
      ]) {
        const findings = await verifyExit("no-motion", dialog(`${animJs} setTimeout(() => close(), 250);`));
        expect(findings.map(v => v.code)).toEqual(["ESCAPE_NOT_CLOSED"]);
      }
    }, 20_000);

    test("settles a WAAPI exit with implicit endpoints (offset 0.25 and 0.75 sharing opacity 0.3)", async () => {
      const findings = await verifyExit("timely", dialog(
        closeAtAnimationEnd("panel.animate([{ opacity: 0.3, offset: 0.25 }, { opacity: 0.3, offset: 0.75 }], 180)")
      ));
      expect(findings.map(v => v.code)).toEqual(["REDUCED_MOTION_IGNORED"]);
      expect(findings[0]?.measured.durationMs).toBe(180);
    }, 20_000);

    test("settles a negative-delay multi-iteration exit animation entering its second iteration", async () => {
      const findings = await verifyExit("timely", dialog(
        closeAtAnimationEnd("panel.animate([{ opacity: 1 }, { opacity: 0.5 }], { duration: 180, iterations: 2, delay: -180 })")
      ));
      expect(findings.map(v => v.code)).toEqual(["REDUCED_MOTION_IGNORED"]);
      expect(findings[0]?.measured.durationMs).toBe(180);
    }, 20_000);

    test("does not mask broken Escape closure with a stationary CSSTransition (translateX(0px)->0% or unused custom property)", async () => {
      const noopTransform = await verifyExit("no-motion", dialog(
        "panel.firstElementChild.classList.add('noop-tr'); setTimeout(() => close(), 250);",
        "",
        "#panel button { transform: translateX(0px); transition: transform 300ms linear; } #panel button.noop-tr { transform: translateX(0%); }",
      ));
      expect(noopTransform.map(v => v.code)).toEqual(["ESCAPE_NOT_CLOSED"]);

      const unusedCustom = await verifyExit("no-motion", dialog(
        "panel.firstElementChild.classList.add('unused-tr'); setTimeout(() => close(), 250);",
        "",
        "@property --not-rendered { syntax: '<number>'; inherits: false; initial-value: 0; } #panel button { --not-rendered: 0; transition: --not-rendered 300ms linear; } #panel button.unused-tr { --not-rendered: 1; }",
      ));
      expect(unusedCustom.map(v => v.code)).toEqual(["ESCAPE_NOT_CLOSED"]);
    }, 20_000);

    test("settles a CSSTransition on a custom property that drives a rendered property", async () => {
      const findings = await verifyExit("timely", dialog(
        `panel.addEventListener('transitionend', () => close(), { once: true }); panel.classList.add('slide-out'); ${finishRunningExits("panel", 180)}`,
        "",
        "@property --slide-x { syntax: '<length>'; inherits: false; initial-value: 0px; } #panel { --slide-x: 0px; transform: translateX(var(--slide-x)); transition: --slide-x 180ms linear; } #panel.slide-out { --slide-x: 24px; }",
      ));
      expect(findings.map(v => v.code)).toEqual(["REDUCED_MOTION_IGNORED"]);
      expect(findings[0]?.measured.durationMs).toBe(180);
    }, 20_000);

    test("settles an exit animation using narrow linear() pulse easing between coarse sample points", async () => {
      const findings = await verifyExit("timely", dialog(
        closeAtAnimationEnd("panel.animate([{ transform: 'translateX(0px)' }, { transform: 'translateX(24px)' }], { duration: 180, easing: 'linear(0 0%, 0 30%, 1 35%, 0 40%, 0 100%)' })")
      ));
      expect(findings.map(v => v.code)).toEqual(["REDUCED_MOTION_IGNORED"]);
      expect(findings[0]?.measured.durationMs).toBe(180);
    }, 20_000);

    test("settles an exit animation whose effect easing (ease-in) composes with a narrow keyframe linear() pulse", async () => {
      const findings = await verifyExit("timely", dialog(
        closeAtAnimationEnd(`panel.animate([
          { transform: 'translateX(0px)', easing: 'linear(0 0%, 0 38%, 1 40%, 0 42%, 0 100%)' },
          { transform: 'translateX(24px)' },
        ], { duration: 220, easing: 'ease-in' })`),
      ));
      expect(findings.map(v => v.code)).toEqual(["REDUCED_MOTION_IGNORED"]);
      expect(findings[0]?.measured.durationMs).toBe(220);
    }, 20_000);

    test("settles a delayed exit animation using remaining delay (delay - currentTime) rather than initial delay", async () => {
      const findings = await verifyExit("timely", dialog(
        closeAtAnimationEnd("(() => { const a = panel.animate([{ opacity: 1 }, { opacity: 0.4 }], { duration: 60, delay: 400 }); a.currentTime = 275; return a; })()")
      ));
      expect(findings.map(v => v.code)).toEqual(["REDUCED_MOTION_IGNORED"]);
      expect(findings[0]?.measured.durationMs).toBe(60);
    }, 20_000);

    test("settles an inherited custom-property transition that animates only a descendant ::before pseudo-element", async () => {
      const findings = await verifyExit("timely", dialog(
        `panel.addEventListener('transitionend', () => close(), { once: true }); panel.classList.add('pseudo-slide'); ${finishRunningExits("panel", 180)}`,
        '<span class="pseudo-dot"></span>',
        "@property --pseudo-x { syntax: '<length>'; inherits: true; initial-value: 0px; } #panel { --pseudo-x: 0px; transition: --pseudo-x 180ms linear; } #panel.pseudo-slide { --pseudo-x: 24px; } #panel .pseudo-dot::before { content: ''; display: inline-block; width: 8px; height: 8px; background: #dc2626; transform: translateX(var(--pseudo-x)); }",
      ));
      expect(findings.map(v => v.code)).toEqual(["REDUCED_MOTION_IGNORED"]);
      expect(findings[0]?.measured.durationMs).toBe(180);
    }, 20_000);

    test("settles a painted ::before exit even when its host is display:contents (with or without opacity:0) or visibility:hidden (with ::before visibility:visible)", async () => {
      for (const hostRule of [
        "#panel .pseudo-dot { display: contents; --pseudo-host-x: 0px; transition: --pseudo-host-x 180ms linear; }",
        "#panel .pseudo-dot { display: contents; opacity: 0; --pseudo-host-x: 0px; transition: --pseudo-host-x 180ms linear; }",
        "#panel .pseudo-dot { visibility: hidden; --pseudo-host-x: 0px; transition: --pseudo-host-x 180ms linear; }",
      ]) {
        const findings = await verifyExit("timely", dialog(
          `const dot = panel.querySelector('.pseudo-dot'); dot.addEventListener('transitionend', () => close(), { once: true }); dot.classList.add('pseudo-slide'); ${finishRunningExits("dot", 180)}`,
          '<span class="pseudo-dot"></span>',
          `@property --pseudo-host-x { syntax: '<length>'; inherits: true; initial-value: 0px; } ${hostRule} #panel .pseudo-dot.pseudo-slide { --pseudo-host-x: 24px; } #panel .pseudo-dot::before { content: ''; visibility: visible; display: inline-block; width: 8px; height: 8px; background: #dc2626; transform: translateX(var(--pseudo-host-x)); }`,
        ));
        expect(findings.map(v => v.code)).toEqual(["REDUCED_MOTION_IGNORED"]);
        expect(findings[0]?.measured.durationMs).toBe(180);
      }
    }, 60_000);

    test("settles a visible descendant exit through display:contents, axis-selective clip, or fixed-position escape from 0x0 overflow:hidden", async () => {
      for (const markup of [
        '<div class="wrap" style="width:0;height:0"><div style="display:contents"><div style="width:20px;height:20px;background:#dc2626"></div></div></div>',
        '<div class="wrap" style="width:20px;height:0;overflow-x:clip;overflow-y:visible"><div style="width:20px;height:20px;background:#dc2626"></div></div>',
      ]) {
        const findings = await verifyExit("timely", dialog(
          closeAtAnimationEnd("panel.querySelector('.wrap').animate([{ transform: 'translateX(0px)' }, { transform: 'translateX(24px)' }], 180)"),
          markup,
        ));
        expect(findings.map(v => v.code)).toEqual(["REDUCED_MOTION_IGNORED"]);
        expect(findings[0]?.measured.durationMs).toBe(180);
      }

      const bowtie33 = "polygon(" + [
        "0% 0%", "100% 100%",
        ...Array.from({ length: 29 }, (_, i) => `${Math.round(((29 - i) / 30) * 100)}% 100%`),
        "0% 100%", "100% 0%",
      ].join(",") + ")";
      const retraced141 = "polygon(evenodd," + [
        "0% 0%", "100% 0%", "100% 100%", "0% 100%",
        "0% 0%",
        ...Array.from({ length: 125 }, (_, i) => (i % 2 === 0 ? "50% 0%" : "0% 0%")),
        "0% 25%", "75% 25%", "75% 75%", "25% 75%", "25% 25%", "0% 25%",
        "0% 50%", "50% 50%", "50% 100%", "0% 100%", "0% 50%",
      ].join(",") + ")";
      const svgObjData = "data:image/svg+xml," + encodeURIComponent(
        "<svg xmlns='http://www.w3.org/2000/svg' width='20' height='20'><rect width='20' height='20' fill='#dc2626'/></svg>",
      );
      const subpixelVisibleMarkup = browser === "webkit"
        ? '<div class="wrap" style="width:0;height:0;overflow:hidden"><div style="position:fixed;top:16px;left:16px;width:19.6px;height:19.6px;background:#dc2626;transform:scale(20);transform-origin:0 0;clip-path:inset(9.9px)"></div></div>'
        : '<div class="wrap" style="width:0;height:0;overflow:hidden"><div style="position:fixed;top:16px;left:16px;width:20.4px;height:20.4px;background:#dc2626;transform:scale(20);transform-origin:0 0;clip-path:inset(10.1px)"></div></div>';
      const subpixelVisibleObjectMarkup = browser === "webkit"
        ? `<div class="wrap" style="width:0;height:0;overflow:hidden"><div style="position:fixed;top:16px;left:16px"><object data="${svgObjData}" style="width:19.6px;height:19.6px;transform:scale(20);transform-origin:0 0;clip-path:inset(9.9px)"></object></div></div>`
        : `<div class="wrap" style="width:0;height:0;overflow:hidden"><div style="position:fixed;top:16px;left:16px"><object data="${svgObjData}" style="width:20.4px;height:20.4px;transform:scale(20);transform-origin:0 0;clip-path:inset(10.1px)"></object></div></div>`;
      for (const fixedMarkup of [
        '<div class="wrap" style="width:0;height:0;overflow:hidden"><div style="position:fixed;top:16px;left:16px;width:20px;height:20px;background:#dc2626"></div></div>',
        '<div class="wrap" style="width:0;height:0;overflow:hidden"><div style="position:fixed;top:16px;left:16px;width:0;height:0"><div style="width:20px;height:20px;background:#dc2626"></div></div></div>',
        '<div class="wrap" style="width:0;height:0;overflow:hidden"><span style="content-visibility:auto"><div style="position:fixed;top:16px;left:16px;width:20px;height:20px;background:#dc2626"></div></span></div>',
        '<div class="wrap" style="width:0;height:0;overflow:hidden"><div style="position:fixed;top:16px;left:16px;width:20px;height:20px;background:#dc2626;transform:scale(0.5);clip-path:inset(6px)"></div></div>',
        '<div class="wrap" style="width:0;height:0;overflow:hidden"><div style="position:fixed;top:16px;left:16px;width:20px;height:20px;background:#dc2626;clip-path:polygon(0% 0%,100% 100%,0% 100%,100% 0%)"></div></div>',
        `<div class="wrap" style="width:0;height:0;overflow:hidden"><div style="position:fixed;top:16px;left:16px;width:20px;height:20px;background:#dc2626;clip-path:${bowtie33}"></div></div>`,
        `<div class="wrap" style="width:0;height:0;overflow:hidden"><div style="position:fixed;top:16px;left:16px;width:40px;height:40px;background:#dc2626;clip-path:${retraced141}"></div></div>`,
        '<div class="wrap" style="width:0;height:0;overflow:hidden"><div style="position:fixed;top:16px;left:16px"><span style="width:1px;height:1px;clip-path:inset(4px)">Hello</span></div></div>',
        '<span class="wrap" style="width:1px;height:1px;clip-path:inset(4px)">Hello</span>',
        '<div class="wrap"><span style="display:contents">Hello</span></div>',
        '<div class="wrap" style="text-decoration:underline red"><span style="display:contents;color:transparent">Hello</span></div>',
        '<div class="wrap"><span style="display:inline;color:transparent;text-decoration:underline red">Hello</span></div>',
        '<div class="wrap" style="width:32px;height:32px;box-shadow:30px 0 2px -6px red"></div>',
        '<div class="wrap" style="width:32px;height:32px;overflow:hidden"><div style="width:32px;height:32px;border-radius:50%;box-shadow:0 0 4px 2px red"></div></div>',
        '<div class="wrap" style="width:32px;height:32px;overflow:hidden"><div style="width:32px;height:32px;box-shadow:inset 0 0 4px 4px red"></div></div>',
        '<div class="wrap" style="width:32px;height:64px;overflow:hidden"><div style="width:32px;height:32px;box-shadow:0 4px 0 0 red"></div></div>',
        '<div class="wrap" style="width:32px;height:64px;overflow:hidden"><div style="width:32px;height:32px;transform:rotate(90deg);box-shadow:36px 4px 0 0 red"></div></div>',
        '<div class="wrap" style="width:32px;height:64px;overflow:hidden"><div style="width:32px;height:32px;transform:rotate(45deg);box-shadow:24px 0 0 0 red"></div></div>',
        '<div class="wrap" style="width:32px;height:64px;overflow:hidden"><div style="width:32px;height:32px;transform:rotate(45deg);box-shadow:33px 0 0 0 red"></div></div>',
        '<div class="wrap" style="position:fixed;top:160px;left:160px;width:32px;height:64px;overflow:hidden;transform:rotate(180deg);transform-origin:0 0;border-right:16px solid transparent"><div style="width:32px;height:32px;box-shadow:0 36px 0 0 red"></div></div>',
        '<div class="wrap" style="position:fixed;top:160px;left:160px;width:32px;height:64px;overflow:hidden;transform:rotate(45deg)"><div style="width:32px;height:32px;box-shadow:0 36px 0 0 red"></div></div>',
        '<div class="wrap" style="position:fixed;top:160px;left:160px;width:32px;height:32px;overflow-x:clip;overflow-y:visible;transform:rotate(90deg)"><div style="width:32px;height:32px;box-shadow:0 36px 0 0 red"></div></div>',
        ...(browser === "chromium"
          ? [
            '<div class="wrap" style="position:fixed;top:160px;left:160px;width:32px;height:40px;overflow:clip;overflow-clip-margin:20px;border-radius:4px;transform:rotate(45deg)"><div style="width:32px;height:32px;box-shadow:0 44px 2px 0 red"></div></div>',
            '<div class="wrap" style="position:fixed;top:160px;left:160px;width:32px;height:0;overflow:clip;overflow-clip-margin:20px;border-radius:4px"><div style="width:32px;height:12px;box-shadow:0 4px 0 0 red"></div></div>',
            '<div class="wrap" style="position:fixed;top:160px;left:160px;width:32px;height:0;contain:paint;overflow-clip-margin:20px;border-radius:4px"><div style="width:32px;height:12px;box-shadow:0 4px 0 0 red"></div></div>',
          ]
          : [
            isMacWebKit
              ? '<div class="wrap" style="position:fixed;top:160px;left:160px;width:32px;height:32px;overflow:hidden;transform:rotate(45deg)"><div style="width:32px;height:32px;box-shadow:0 32px 0 0 red"></div></div>'
              : '<div class="wrap" style="position:fixed;top:160px;left:160px;width:32px;height:33px;overflow:hidden;transform:rotate(45deg)"><div style="width:32px;height:32px;box-shadow:0 32px 0 0 red"></div></div>',
          ]),
        subpixelVisibleMarkup,
        subpixelVisibleObjectMarkup,
      ]) {
        const fixedEscape = await verifyExit("timely", dialog(
          closeAtAnimationEnd("panel.querySelector('.wrap').animate([{ opacity: 1 }, { opacity: 0.2 }], 180)"),
          fixedMarkup,
        ));
        expect(fixedEscape.map(v => v.code), fixedMarkup).toEqual(["REDUCED_MOTION_IGNORED"]);
        expect(fixedEscape[0]?.measured.durationMs).toBe(180);
      }

      for (const pseudoCss of [
        'content: "" ""; padding-inline: 8px; background: #dc2626;',
        'content: "" ""; padding-inline: 8px; background: #dc2626; font-size: 16px; line-height: 0;',
        'content: "" ""; padding-inline: 8px; padding-block: 4px; background: #dc2626; font-size: 0; line-height: 0;',
      ]) {
        const paddedEmptyPseudo = await verifyExit("timely", dialog(
          closeAtAnimationEnd("panel.querySelector('.padded-empty').animate([{ opacity: 1 }, { opacity: 0.2 }], { duration: 180, pseudoElement: '::before' })"),
          '<span class="padded-empty"></span>',
          `#panel .padded-empty::before { ${pseudoCss} }`,
        ));
        expect(paddedEmptyPseudo.map(v => v.code)).toEqual(["REDUCED_MOTION_IGNORED"]);
        expect(paddedEmptyPseudo[0]?.measured.durationMs).toBe(180);
      }

      if (browser === "webkit") {
        const wsUnderline = await verifyExit("timely", dialog(
          closeAtAnimationEnd("panel.querySelector('.ws-pre').animate([{ opacity: 1 }, { opacity: 0.2 }], { duration: 180, pseudoElement: '::before' })"),
          '<span class="ws-pre"></span>',
          '#panel .ws-pre::before { content: " "; white-space: pre; text-decoration: underline red; }',
        ));
        expect(wsUnderline.map(v => v.code)).toEqual(["REDUCED_MOTION_IGNORED"]);
        expect(wsUnderline[0]?.measured.durationMs).toBe(180);
      }

      const blurEdgeShadow = isMacWebKit ? "0 0 1px -1px red" : "0 0 2px -1.5px red";
      const blurEdge = await verifyExit("timely", dialog(
        closeAtAnimationEnd("panel.querySelector('.blur-edge').animate([{ opacity: 1 }, { opacity: 0.2 }], 180)"),
        `<div class="blur-edge" style="width:32px;height:32px;box-shadow:${blurEdgeShadow}"></div>`,
      ));
      expect(blurEdge.map(v => v.code), blurEdgeShadow).toEqual(["REDUCED_MOTION_IGNORED"]);
      expect(blurEdge[0]?.measured.durationMs).toBe(180);

      // Cold engine (no prior shadow probe warmed) must still settle a genuinely painted borderline shadow on Escape.
      await withIsolatedEngine(async coldEngine => {
        const coldDoc = dialog(
          coldShadowExit,
          '<div class="cold-sh" style="width:32px;height:32px;box-shadow:2px 0 2px -2px red"></div>',
        );
        const coldReport = await timedEscape(coldEngine, "timely", coldDoc, async doc => {
          const report = await verifyFixture(doc, ["1280x800"], 10_000, coldEngine);
          await coldEngine.close();
          return report;
        });
        const coldCodes = coldReport.violations
          .filter(v => v.code === "REDUCED_MOTION_IGNORED" || v.code === "ESCAPE_NOT_CLOSED")
          .map(v => v.code);
        expect(coldCodes).toEqual(["REDUCED_MOTION_IGNORED"]);
      });
    }, 240_000);

    test("waits for late Escape delivery after a slow driver acknowledgement", () => withIsolatedEngine(async isolated => {
      const b = await isolated.ensureBrowser() as Browser;
      const newContext = b.newContext.bind(b);
      let deliver = false;
      let presses = 0;
      let delivery: Promise<void> | undefined;
      b.newContext = async (...args) => {
        const ctx = await newContext(...args);
        ctx.on("page", page => {
          const press = page.keyboard.press.bind(page.keyboard);
          page.keyboard.press = async (key, options) => {
            if (key !== "Escape") return press(key, options);
            presses++;
            await Bun.sleep(160);
            if (deliver) delivery = Bun.sleep(20).then(() => press(key, options));
          };
        });
        return ctx;
      };
      for (deliver of [false, true]) {
        const run = async (doc: string) => {
          presses = 0;
          const result = await verifyFixture(doc, ["1280x800"], 10_000, isolated);
          await delivery;
          return result;
        };
        const fixture = dialog("close();");
        const report = deliver ? await timedEscape(isolated, "timely", fixture, run) : await run(fixture);
        expect(presses).toBe(1);
        expect(report.partial, JSON.stringify(report.partialReasons)).toBe(!deliver);
        if (!deliver) expect(report.partialReasons).toEqual(["escape-key-not-delivered"]);
        expect(report.violations.filter(v => v.code === "ESCAPE_NOT_CLOSED" || v.code === "FOCUS_NOT_RESTORED")).toEqual([]);
      }
    }), 30_000);

    test("anchors Escape grace and 350ms cap to in-page key delivery rather than a stale event.timeStamp", () => withIsolatedEngine(async isolated => {
      const b = await isolated.ensureBrowser() as Browser;
      const newContext = b.newContext.bind(b);
      b.newContext = async (...args) => {
        const ctx = await newContext(...args);
        await ctx.addInitScript(() => {
          const original = Object.getOwnPropertyDescriptor(Event.prototype, "timeStamp")!.get!;
          Object.defineProperty(Event.prototype, "timeStamp", {
            get() {
              const stamp = original.call(this);
              return this.isTrusted && this.type === "keydown" && this.key === "Escape"
                ? Math.max(1, stamp - 180) : stamp;
            },
          });
        });
        ctx.on("page", page => {
          const press = page.keyboard.press.bind(page.keyboard);
          page.keyboard.press = async (key, options) => {
            // Ensure even a fast document has a full 180ms of timestamp history.
            if (key === "Escape") await page.waitForFunction(() => performance.now() >= 200);
            return press(key, options);
          };
        });
        return ctx;
      };
      const run = async (exit: string, region?: EscapeRegion) => {
        const verify = (doc: string) => verifyFixture(doc, ["1280x800"], 10_000, isolated);
        const report = region ? await timedEscape(isolated, region, dialog(exit), verify) : await verify(dialog(exit));
        const findings = motionFindings(report);
        return {
          partial: report.partial, reasons: report.partialReasons ?? [],
          codes: findings.map(v => v.code),
          duration: findings.find(v => v.code === "REDUCED_MOTION_IGNORED")?.measured.durationMs,
        };
      };
      expect({
        synchronous: await run("close();", "timely"),
        timely: await run(closeAtAnimationEnd("panel.animate([{ opacity: 1 }, { opacity: 0.2 }], 180)"), "timely"),
        late: await run("panel.animate([{ opacity: 1 }, { opacity: 0.2 }], 450).finished.then(() => close());", "late"),
      }).toEqual({
        synchronous: { partial: false, reasons: [], codes: [], duration: undefined },
        timely: { partial: false, reasons: [], codes: ["REDUCED_MOTION_IGNORED"], duration: 180 },
        late: { partial: false, reasons: [], codes: ["ESCAPE_NOT_CLOSED", "REDUCED_MOTION_IGNORED"], duration: 450 },
      });
      const blocked = await run("const until = performance.now() + 200; while (performance.now() < until) {} close();");
      expect(blocked.partial).toBe(true);
      expect(blocked.reasons).toEqual(["escape-observation-timeout"]);
    }), 30_000);

    if (process.platform === "darwin") {
      if (browser === "chromium") {
        test("parallel Chromium viewports do not steal foreground focus during Escape", () => withIsolatedEngine(async isolated => {
          const b = await isolated.ensureBrowser() as Browser;
          const newContext = b.newContext.bind(b);
          const dismissed = new Set<number>();
          let bringToFrontCalls = 0;
          b.newContext = async (...args) => {
            const ctx = await newContext(...args);
            ctx.on("page", page => {
              const front = page.bringToFront.bind(page);
              page.bringToFront = async () => {
                bringToFrontCalls++;
                await front();
              };
              page.on("console", msg => {
                if (msg.text() === "dialog-dismissed") dismissed.add(page.viewportSize()!.width);
              });
            });
            return ctx;
          };
          const report = await verifyFixture(dialog('close(); console.log("dialog-dismissed");'),
            ["375x812", "1280x800"], 10_000, isolated);
          expect(bringToFrontCalls).toBe(0);
          expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
          expect(dismissed).toEqual(new Set([375, 1280]));
          expect(report.violations.filter(v =>
            v.code === "ESCAPE_NOT_CLOSED" || v.code === "FOCUS_NOT_RESTORED" || v.code === "REDUCED_MOTION_IGNORED")).toEqual([]);
        }), 20_000);
      }

      test.each(["wall stall", "frame timeout"])("warms the timeline before Escape after a %s", scenario => withIsolatedEngine(async isolated => {
        const b = await isolated.ensureBrowser() as Browser;
        const observations: string[] = [];
        const newContext = b.newContext.bind(b);
        b.newContext = async (...args) => {
          const ctx = await newContext(...args);
          ctx.on("page", page => {
            page.on("console", msg => {
              if (msg.text().startsWith("escape-warmup=")) observations.push(msg.text().slice("escape-warmup=".length));
            });
            const front = page.bringToFront.bind(page);
            page.bringToFront = async () => {
              await front();
              await page.evaluate(timeout => {
                if (!document.querySelector("#panel:not([hidden])")) return;
                const root = document.documentElement;
                const animate = root.animate.bind(root);
                const raf = window.requestAnimationFrame.bind(window);
                let ticks = 0;
                let warmup: Animation | undefined;
                // Keep timestamps close even when the second callback arrives late.
                window.requestAnimationFrame = fn => raf(() => {
                  if (timeout) return;
                  ticks++;
                  if (ticks === 2) setTimeout(() => fn(32), 80);
                  else fn(ticks * 16);
                });
                root.animate = (keyframes, options) => {
                  const animation = animate(keyframes, options);
                  if (Array.isArray(keyframes) && !keyframes.length && options === 1) {
                    warmup = animation;
                    window.requestAnimationFrame = raf;
                  }
                  return animation;
                };
                window.addEventListener("keydown", event => {
                  if (event.key !== "Escape") return;
                  window.requestAnimationFrame = raf;
                  console.log("escape-warmup=" + ticks + ":" + warmup?.playState);
                }, { capture: true, once: true });
              }, scenario === "frame timeout");
            };
          });
          return ctx;
        };
        const shadow = scenario === "frame timeout"
          ? '<div style="width:32px;height:32px;box-shadow:2px 0 2px -2px red"></div>' : "";
        const report = await verifyFixture(dialog("close();", shadow), ["1280x800"], 10_000, isolated);
        expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
        expect(observations).toHaveLength(1);
        const [ticks, state] = observations[0]!.split(":");
        expect(state).toBe("idle");
        if (scenario === "wall stall") expect(Number(ticks)).toBeGreaterThanOrEqual(3);
        else expect(Number(ticks)).toBe(0);
      }), 20_000);

      test("restores widget frames before Escape with a new or recreated shadow probe", () => withIsolatedEngine(async cold => {
        const b = await cold.ensureBrowser() as Browser;
        const { shadowProbeContexts: probes } = cold as unknown as {
          shadowProbeContexts: Map<number, { page: Page }>;
        };
        const frames: number[] = [];
        const warmupStates: string[] = [];
        const newContext = b.newContext.bind(b);
        b.newContext = async (...args) => {
          const ctx = await newContext(...args);
          ctx.on("page", page => {
            page.on("console", msg => {
              if (msg.text().startsWith("widget-frames=")) frames.push(Number(msg.text().split("=")[1]));
              if (msg.text().startsWith("widget-warmup=")) warmupStates.push(msg.text().slice("widget-warmup=".length));
            });
            const front = page.bringToFront.bind(page);
            page.bringToFront = async () => {
              await front();
              const probe = probes.get(1)?.page;
              if (!probe || probe.isClosed() || page === probe) return;
              await page.evaluate(() => {
                // Count distinct requested frames, never elapsed time or frames on the probe page.
                const ticks = new Set<number>();
                const raf = window.requestAnimationFrame.bind(window);
                // Simulate one throttled interval, then resume normal timestamps.
                window.requestAnimationFrame = fn => raf(t => { ticks.add(t); fn(ticks.size === 1 ? t - 100 : t); });
                const record = () => console.log("widget-frames=" + ticks.size);
                if (document.querySelector("#panel")) {
                  const root = document.documentElement;
                  const animate = root.animate.bind(root);
                  let warmup: Animation | undefined;
                  root.animate = (keyframes, options) => {
                    const animation = animate(keyframes, options);
                    if (Array.isArray(keyframes) && !keyframes.length && options === 1) warmup = animation;
                    return animation;
                  };
                  window.addEventListener("keydown", e => {
                    if (e.key !== "Escape") return;
                    record();
                    console.log("widget-warmup=" + warmup?.playState);
                  }, { capture: true, once: true });
                } else {
                  const resolve = window.__kikuProbe.resolveBorderlineShadow;
                  window.__kikuProbe.resolveBorderlineShadow = (id, painted) => { record(); resolve(id, painted); };
                }
              });
            };
          });
          return ctx;
        };
        const shadow = '<div style="width:32px;height:32px;box-shadow:2px 0 2px -2px red"></div>';
        for (const doc of [dialog("close();", shadow), dialog("close();", shadow),
          html(shadow, "main div { animation: fade 2s infinite } @keyframes fade { to { opacity: .2 } }")]) {
          await probes.get(1)?.page.close();
          const report = await verifyFixture(doc, ["1280x800"], 10_000, cold);
          expect(report.partial).toBe(false);
          expect(probes.get(1)?.page.isClosed()).toBe(false);
        }
        expect(frames).toHaveLength(3);
        expect(frames[0]).toBeGreaterThanOrEqual(3);
        expect(frames[1]).toBeGreaterThanOrEqual(3);
        expect(frames[2]).toBeGreaterThanOrEqual(1);
        expect(warmupStates).toEqual(["idle", "idle"]);
      }), 30_000);
    }

    test("a slow pending WAAPI scrub preserves the Escape deadline in either direction", async () => {
      // Start in the same task as the first exit sample, before a compositor
      // commit. A synchronous style flush stalls document.timeline for that task.
      const slowExit = (duration: number, rate: number, stationary = false) => dialog(`
        const keyAt = performance.now();
        const animations = panel.getAnimations.bind(panel);
        panel.getAnimations = options => {
          delete panel.getAnimations;
          const rate = ${rate};
          const anim = panel.animate([{ opacity: 1 }, { opacity: ${stationary ? 1 : 0.2} }],
            { duration: ${duration} * Math.abs(rate), playbackRate: rate });
          if (rate < 0) { anim.currentTime = ${duration} * Math.abs(rate); anim.playbackRate = rate; }
          const style = window.getComputedStyle;
          let sampled = false;
          window.getComputedStyle = function (el, pseudo) {
            if (el === panel && anim.currentTime > 0 && anim.currentTime < ${duration} * Math.abs(rate)) {
              window.getComputedStyle = style;
              sampled = anim.startTime === null;
              // WebKit may commit a pending play in time even if the scrub lost its anchor.
              // Check the restored timeline before the next compositor tick can mask it.
              queueMicrotask(() => {
                if (sampled && anim.startTime === null) throw new Error("Exit still pending after scrub");
              });
              const stallMs = Math.max(40, Math.min(240, Math.floor(260 - (performance.now() - keyAt))));
              const until = performance.now() + stallMs;
              while (performance.now() < until) {}
            }
            return style(el, pseudo);
          };
          anim.finished.then(() => { if (sampled && !${stationary}) close(); });
          return animations(options);
        };
      `);
      for (const rate of [1, -0.5]) {
        const moving = await verifyExit("timely", slowExit(120, rate));
        expect(moving.map(v => v.code), String(rate)).toEqual(["REDUCED_MOTION_IGNORED"]);
        expect(moving[0]?.measured.durationMs).toBe(120);
      }
      expect((await verifyExit("late", slowExit(365, 1))).map(v => v.code).sort()).toEqual([
        "ESCAPE_NOT_CLOSED", "REDUCED_MOTION_IGNORED",
      ]);
      expect((await verifyExit("no-motion", slowExit(180, 1, true))).map(v => v.code)).toEqual(["ESCAPE_NOT_CLOSED"]);
    }, 60_000);

    test("uses the full Escape cap for pending and settling motion", async () => {
      const b = await engine.ensureBrowser() as Browser;
      const page = await b.newPage();
      try {
        await page.setContent(dialog(""));
        await page.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
        const delays = await page.evaluate(async () => {
          const probe = window.__kikuProbe;
          document.querySelector<HTMLElement>("#trigger")!.click();
          probe.rememberEscapePanel("#trigger", "aria", "dialog", "#panel", 1, 0, 350);
          document.querySelector("#panel")!.animate([{ opacity: 1 }, { opacity: .2 }], 800);
          // Arm the in-page monitor at t=0, then inspect both deadlines without a wall-clock race.
          let now = 0;
          performance.now = () => now;
          await probe.probeBorderlineShadows("escape");
          const waits: number[] = [];
          window.setTimeout = ((fn: () => void, delay: number) => {
            waits.push(delay);
            queueMicrotask(fn);
            return 0;
          }) as typeof window.setTimeout;
          now = 100;
          await probe.waitEscapePendingMotion(500);
          now = 337;
          await probe.settleEscapeMotion(500);
          return waits;
        });
        expect(delays).toEqual([250, 13]);
      } finally {
        await page.close();
      }
    }, 15_000);

    test("does not restart Escape monitoring when a frame arrives after settling without motion", async () => {
      const b = await engine.ensureBrowser() as Browser;
      const page = await b.newPage();
      try {
        await page.setContent('<button id="trigger" aria-controls="panel">Open</button><div id="panel" role="dialog">Details</div>');
        await page.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
        const result = await page.evaluate(async () => {
          const probe = window.__kikuProbe;
          performance.now = () => 0;
          const frames: FrameRequestCallback[] = [];
          window.requestAnimationFrame = fn => frames.push(fn);
          probe.rememberEscapePanel("#trigger", "aria", "dialog", "#panel", 1, 0, 120);
          await probe.probeBorderlineShadows("escape");
          await new Promise(resolve => setTimeout(resolve, 0));
          // A frame already handed off to a page wrapper can outlive cancellation.
          const dispatched = frames.splice(0);
          const settled = await probe.settleEscapeMotion(0);
          for (const callback of dispatched) callback(0);
          return { hadFrames: dispatched.length > 0, settled, queued: frames.length };
        });
        expect(result).toEqual({ hadFrames: true, settled: null, queued: 0 });
      } finally {
        await page.close();
      }
    });

    test("preserves the Escape deadline across late mutations, reopens and native popover toggles", async () => {
      const b = await engine.ensureBrowser() as Browser;
      const page = await b.newPage();
      try {
        await page.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
        const snapshots = await page.evaluate(async () => {
          const probe = window.__kikuProbe;
          let now = 0;
          performance.now = () => now;
          const frames = new Map<number, FrameRequestCallback>();
          let nextFrame = 0;
          window.requestAnimationFrame = fn => { frames.set(++nextFrame, fn); return nextFrame; };
          window.cancelAnimationFrame = id => { frames.delete(id); };
          // Keep the cap timer queued until the snapshot, including for native popovers
          // whose asynchronous toggle event has not fired yet.
          async function snapshot(closeAt: number, finalizeAt: number,
            mode: "dom" | "attribute" | "reopen" | "delayed" | "pending" | "popover" | "popoverDelayed" | "frame" | "frameStall" = "dom") {
            now = 0;
            const native = mode === "popover" || mode === "popoverDelayed";
            document.body.innerHTML = native
              ? '<button id="trigger" popovertarget="panel">Open</button><div id="panel" popover>Details</div>'
              : '<button id="trigger" aria-controls="panel">Open</button><div id="panel" role="dialog">Details</div>';
            const panel = document.querySelector<HTMLElement>("#panel")!;
            if (native) panel.showPopover();
            probe.rememberEscapePanel("#trigger", "aria", native ? "popover" : "dialog", "#panel", 1, 0, 350);
            panel.animate([{ opacity: 1 }, { opacity: .2 }], 800);
            await probe.probeBorderlineShadows("escape");
            now = closeAt;
            if (mode === "frameStall") {
              // The widget blocks the frame, then its finished promise closes the panel
              // before the browser can run another frame or the deadline timer.
              now = 330;
              requestAnimationFrame(() => { now = closeAt; });
              await new Promise(resolve => setTimeout(resolve, 0));
            }
            if (mode === "frame" || mode === "frameStall") {
              for (const [id, callback] of [...frames]) {
                frames.delete(id);
                callback(now);
              }
            }
            if (native) panel.hidePopover();
            else panel.hidden = true;
            if (mode === "delayed" || mode === "popoverDelayed") now = finalizeAt;
            if (mode !== "pending") await Promise.resolve();
            if (mode === "attribute") {
              now = 355;
              panel.setAttribute("data-note", "updated");
              await Promise.resolve();
            } else if (mode === "reopen") {
              now = 355;
              panel.hidden = false;
              await Promise.resolve();
              now = 360;
              panel.hidden = true;
              await Promise.resolve();
            }
            now = finalizeAt;
            const result = await probe.settleEscapeMotion(0);
            if (!result) throw new Error("Missing Escape motion snapshot");
            const { finding, ...snapshot } = result;
            return snapshot;
          }
          return {
            timely: await snapshot(345, 351),
            stalled: await snapshot(345, 380),
            boundary: await snapshot(350, 352),
            unrelated: await snapshot(345, 356, "attribute"),
            popoverTimely: await snapshot(345, 352, "popover"),
            reopened: await snapshot(345, 362, "reopen"),
            openAtCapFrame: await snapshot(351, 351, "frame"),
            frameBoundary: await snapshot(350, 425, "frameStall"),
            frameOverdue: await snapshot(425, 426, "frameStall"),
            delayedObserver: await snapshot(345, 352, "delayed"),
            pendingLate: await snapshot(351, 352, "pending"),
            popoverDelayed: await snapshot(345, 352, "popoverDelayed"),
            late: await snapshot(351, 352),
            popoverLate: await snapshot(351, 352, "popover"),
            outstandingFrames: await new Promise<number>(resolve => setTimeout(() => resolve(frames.size), 0)),
          };
        });
        const closed = { stillOpen: false };
        const open = { stillOpen: true };
        const unknown = { capReason: "escape-observation-timeout" } as const;
        expect(snapshots).toStrictEqual({
          timely: closed, stalled: closed, boundary: closed, unrelated: closed, popoverTimely: closed,
          reopened: open, openAtCapFrame: open, frameBoundary: closed, frameOverdue: open,
          delayedObserver: unknown, pendingLate: unknown, popoverDelayed: unknown,
          late: unknown, popoverLate: unknown, outstandingFrames: 0,
        });
      } finally {
        await page.close();
      }
    }, 15_000);

    test("reports delayed observer delivery after a timely Escape dismissal as partial", async () => {
      const report = await timedEscape(engine, "delayed-observer", dialog(`
        const t0 = performance.now();
        panel.animate([{ opacity: 1 }, { opacity: .5 }], 800);
        setTimeout(() => {
          close();
          while (performance.now() - t0 < 356) {}
        }, 200);
      `), doc => verifyFixture(doc));
      const codes = report.violations.map(v => v.code);
      expect(report.partial, JSON.stringify({ codes, reasons: report.partialReasons })).toBe(true);
      expect(report.partialReasons).toContain("escape-observation-timeout");
      expect(codes).not.toContain("ESCAPE_NOT_CLOSED");
      expect(codes).toContain("REDUCED_MOTION_IGNORED");
    }, 15_000);

    test("keeps the motion finding when tooltip dismissal cannot be timed", async () => {
      const report = await timedEscape(engine, "delayed-observer", html(`
        <button id="trigger" aria-describedby="tip">Tooltip</button>
        <span id="tip" role="tooltip" hidden>Tooltip text</span>`, `
        #tip { position: absolute; top: 145px; left: 24px; padding: 8px; background: #18181b; color: white; }`, `
        const trigger = document.querySelector('#trigger');
        const tip = document.querySelector('#tip');
        trigger.onmouseenter = trigger.onfocus = () => { tip.hidden = false; };
        trigger.onmouseleave = trigger.onblur = () => { tip.hidden = true; };
        addEventListener('keydown', e => {
          if (e.key !== "Escape" || tip.hidden) return;
          const t0 = performance.now();
          tip.animate([{ opacity: 1 }, { opacity: .5 }], 800);
          setTimeout(() => {
            tip.hidden = true; window.recordClose?.();
            while (performance.now() - t0 < 356) {}
          }, 200);
        });
      `), doc => verifyFixture(doc));
      expect(report.partial).toBe(true);
      expect(report.partialReasons).toEqual(["escape-observation-timeout"]);
      const findings = motionFindings(report);
      expect(findings.map(v => v.code)).toEqual(["REDUCED_MOTION_IGNORED"]);
    }, 15_000);

    test("reports a late rAF dismissal when a stall crosses the Escape deadline", async () => {
      const report = await timedEscape(engine, "late", dialog(`
        const t0 = performance.now();
        panel.animate([{ opacity: 1 }, { opacity: .5 }], 800);
        setTimeout(() => { while (performance.now() - t0 < 370) {} }, 343);
        function dismiss() {
          if (performance.now() - t0 >= 365) close();
          else requestAnimationFrame(dismiss);
        }
        requestAnimationFrame(dismiss);
      `, `<script>
        document.querySelector("#inside").onkeydown = e => { if (e.key === "Tab") e.preventDefault(); };
      </script>`), doc => verifyFixture(doc));
      expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
      expect(report.violations.map(v => v.code).sort()).toEqual(["ESCAPE_NOT_CLOSED", "REDUCED_MOTION_IGNORED"]);
    }, 15_000);

    test("retains only painted, changing Escape motion across a slow borderline probe", () => withIsolatedEngine(async testEngine => {
      const verify = (doc: string) => verifyFixture(doc, ["1280x800"], 10_000, testEngine);
      // Warm the DPR=1 probe before delaying delivery of real pixel measurements.
      const warm = await verify(html('<div style="width:32px;height:32px;box-shadow:2px 0 2px -2px red;animation:spin 1s linear infinite"></div>'));
      expect(warm.partial, JSON.stringify(warm.partialReasons)).toBe(false);
      const probe = testEngine as unknown as {
        measureIsolatedShadowPainted: (browser: Browser, spec: unknown, maxDeadline?: number) => Promise<boolean | null>;
      };
      const measure = probe.measureIsolatedShadowPainted.bind(testEngine);
      for (const [label, hidden, endOpacity, duration, closeAt, withNonBorderline, preDelayMs, postDelayMs, region, expected] of [
        ["visible", false, 0.1, 180, 180, false, 280, 0, "timely", ["REDUCED_MOTION_IGNORED"]],
        ["late-close-past-350ms", false, 0.1, 365, 365, false, 280, 120, "late", ["ESCAPE_NOT_CLOSED", "REDUCED_MOTION_IGNORED"]],
        ["delayed-delivery", false, 0.1, 180, 180, false, 0, 230, "timely", ["REDUCED_MOTION_IGNORED"]],
        ["clipped", true, 0.1, 300, 215, false, 0, 230, "no-motion", ["ESCAPE_NOT_CLOSED"]],
        ["stationary", false, 1, 300, 215, false, 0, 230, "no-motion", ["ESCAPE_NOT_CLOSED"]],
        ["non-borderline+clipped", true, 0.1, 300, 180, true, 0, 230, "timely", ["REDUCED_MOTION_IGNORED"]],
        ["non-borderline-unclosed", true, 0.1, 300, null, true, 0, 230, "late", ["ESCAPE_NOT_CLOSED", "REDUCED_MOTION_IGNORED"]],
      ] as const) {
        const pixels: Array<boolean | null> = [];
        probe.measureIsolatedShadowPainted = async (...args) => {
          if (preDelayMs) await Bun.sleep(preDelayMs);
          const painted = await measure(...args);
          pixels.push(painted);
          if (postDelayMs) await Bun.sleep(postDelayMs);
          return painted;
        };
        const doc = dialog(
          `panel.classList.add("closing");${closeAt === null ? "" : ` setTimeout(() => close(), ${closeAt});`}`,
          `<div style="position:relative;width:${hidden ? 20 : 14}px;height:40px;overflow:clip"><div class="ht"></div></div>` +
            (withNonBorderline ? '<div class="vis" style="width:20px;height:20px;background:red"></div>' : ""),
          `@keyframes ht-exit { from { opacity: 1; } to { opacity: ${endOpacity}; } }
           .ht::after { display: block; height: 30px; color: red; ${hidden
             ? 'content: "      X"; white-space: pre; width: 100px; font: 16px/30px monospace;'
             : 'content: "X"; width: 28px; font: 20px/30px Arial; text-align: right; text-align-last: left;'} }
           #panel.closing .ht::after { animation: ht-exit ${duration}ms linear forwards; }` +
            (withNonBorderline ? "\n#panel.closing .vis { animation: ht-exit 180ms linear forwards; }" : ""),
        );
        const report = await timedEscape(testEngine, region, doc, measured => {
          pixels.length = 0;
          return verify(measured);
        });
        const findings = motionFindings(report);
        expect(findings.map(v => v.code), label).toEqual([...expected]);
        expect(pixels, label).toEqual([!hidden]);
        if ((expected as readonly string[]).includes("REDUCED_MOTION_IGNORED")) {
          expect(findings.find(v => v.code === "REDUCED_MOTION_IGNORED")?.measured.durationMs, label).toBe(withNonBorderline ? 180 : duration);
        }
      }
    }), 45_000);

    const hidden34 = `<div style="display:flex;flex-wrap:wrap;width:360px">${Array.from({ length: 34 }, (_, i) =>
      `<div style="position:relative;width:20px;height:16px;overflow:clip"><div class="ht" id="hv${i}"></div></div>`,
    ).join("")}</div>`;
    const trailingVis = `<div style="position:relative;width:14px;height:40px;overflow:clip"><div id="vis-tail"></div></div>`;
    function borderlineTextExit(visible: boolean) {
      return dialog(
        `panel.addEventListener("animationend", () => close(), { once: true }); panel.classList.add("closing"); ${finishRunningExits("panel", 180)}`,
        hidden34 + (visible ? trailingVis : ""),
        `@keyframes ht-exit { from { opacity: 1; } to { opacity: 0.1; } }
         .ht::after { content: "      X"; white-space: pre; display: block; width: 100px; height: 16px; font: 16px/16px monospace; color: red; }
         #vis-tail::after { content: "X"; display: block; width: 28px; height: 30px; font: 20px/30px Arial; text-align: right; text-align-last: left; color: red; }
         #panel.closing .ht::after, #panel.closing #vis-tail::after { animation: ht-exit 180ms linear forwards; }`,
      );
    }

    test("bounds style reads for 35 borderline exits within the Escape cap", async () => {
      const b = await engine.ensureBrowser() as Browser;
      const snapshot = await timedEscape(engine, "timely", borderlineTextExit(true), async doc => {
        const page = await b.newPage();
        try {
          await page.setContent(doc);
          await page.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
          const result = await page.evaluate(async () => {
            const probe = window.__kikuProbe;
            document.querySelector<HTMLElement>("#trigger")!.click();
            probe.rememberEscapePanel("#trigger", "aria", "dialog", "#panel", 1, 0, 120);
            // Start the fixture without arming the trusted-key early scan.
            window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
            const style = window.getComputedStyle;
            let reads = 0;
            window.getComputedStyle = (...args) => { reads++; return style(...args); };
            const specs = await probe.probeBorderlineShadows("escape");
            window.getComputedStyle = style;
            for (const spec of specs) probe.resolveBorderlineShadow(spec.id, spec.width === 28);
            const settled = await probe.settleEscapeMotion(350);
            return { reads, widths: specs.map(s => s.width), stillOpen: settled?.stillOpen, capReason: settled?.capReason };
          });
          expect(result.reads).toBeLessThan(800);
          expect(result.widths).toContain(28);
          expect(result.widths).toContain(100);
          return result;
        } finally {
          await page.close();
        }
      });
      expect(snapshot.stillOpen).toBe(false);
    }, 20_000);

    test("restores ancestor scale before grouping a descendant exit", async () => {
      const b = await engine.ensureBrowser() as Browser;
      const page = await b.newPage();
      try {
        await page.setContent(dialog("", '<div id="ancestor"><div id="leaf" style="width:32px;height:32px;box-shadow:2px 0 2px -2px red"></div></div>'));
        await page.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
        const matrices = await page.evaluate(async () => {
          const probe = window.__kikuProbe;
          document.querySelector<HTMLElement>("#trigger")!.click();
          probe.rememberEscapePanel("#trigger", "aria", "dialog", "#panel", 1, 0, 120);
          document.querySelector("#leaf")!.animate([{ opacity: 1 }, { opacity: .2 }], 800);
          document.querySelector("#ancestor")!.animate([{ transform: "scale(1)" }, { transform: "scale(1.5)" }], 800);
          return (await probe.probeBorderlineShadows("escape")).map(spec => spec.matrix);
        });
        expect(matrices).toEqual([[1, 0, 0, 1]]);
      } finally {
        await page.close();
      }
    }, 15_000);

    async function verifyWithGap(delayMs: number, region: EscapeRegion, fixture: string) {
      const b = await engine.ensureBrowser() as Browser;
      const page = await b.newPage();
      const proto = Object.getPrototypeOf(page) as {
        evaluate: (...args: unknown[]) => Promise<unknown>;
      };
      await page.close();
      const original = proto.evaluate;
      let hits = 0;
      proto.evaluate = async function (this: Page, ...args: unknown[]) {
        const fn = args[0];
        if (typeof fn === "function" && fn.toString().includes('probeBorderlineShadows("escape"')) {
          hits++;
          await Bun.sleep(delayMs);
          // On a fast first frame, make sure the exit has actually left getAnimations().
          await this.waitForFunction(() => !document.querySelector("#panel, #tip:not([hidden])"), null, { timeout: 2000 });
        }
        return original.apply(this, args);
      };
      try {
        const report = await timedEscape(engine, region, fixture, doc => {
          hits = 0;
          return verifyFixture(doc);
        });
        expect(hits).toBe(1);
        return motionFindings(report);
      } finally {
        proto.evaluate = original;
      }
    }

    test("retains short visible exits across a 120ms Escape probe RPC gap", async () => {
      const tooltip = await verifyWithGap(120, "timely", cssTooltipExit());
      const moving = await verifyWithGap(120, "timely", dialog(
        closeAtAnimationEnd("panel.animate([{ opacity: 1 }, { opacity: .2 }], 150)"),
      ));
      const stationary = await verifyWithGap(120, "no-motion", dialog(
        "panel.animate([{ opacity: 1 }, { opacity: 1 }], 150); setTimeout(() => close(), 200);",
      ));
      expect({
        tooltip: tooltip.map(v => v.code),
        moving: moving.map(v => v.code),
        stationary: stationary.map(v => v.code),
      }).toEqual({
        tooltip: ["REDUCED_MOTION_IGNORED"],
        moving: ["REDUCED_MOTION_IGNORED"],
        stationary: ["ESCAPE_NOT_CLOSED"],
      });
      expect(tooltip[0]?.measured.durationMs).toBe(150);
      expect(moving[0]?.measured.durationMs).toBe(150);
    }, 45_000);

    test.each(["with visible tail", "hidden only"])("retains borderline text across a 220ms Escape probe RPC gap (%s)", async label => {
      const visible = label === "with visible tail";
      const findings = await verifyWithGap(220, visible ? "timely" : "no-motion", borderlineTextExit(visible));
      expect(findings.map(v => v.code)).toEqual([visible ? "REDUCED_MOTION_IGNORED" : "ESCAPE_NOT_CLOSED"]);
      if (visible) expect(findings[0]?.measured.durationMs).toBe(180);
    }, 15_000);

    test("does not scrub a pixel-confirmed borderline exit a third time at settle", async () => {
      const b = await engine.ensureBrowser() as Browser;
      const page = await b.newPage();
      try {
        await page.setContent(dialog("", '<div id="moving" style="width:32px;height:32px;box-shadow:2px 0 2px -2px red"></div>'));
        await page.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
        const reads = await page.evaluate(async () => {
          const probe = window.__kikuProbe;
          document.querySelector<HTMLElement>("#trigger")!.click();
          probe.rememberEscapePanel("#trigger", "aria", "dialog", "#panel", 1, 0, 350);
          const animation = document.querySelector("#moving")!.animate([{ opacity: 1 }, { opacity: .2 }], 800);
          // Each scrub starts at the low endpoint. Keyframe reads alone can
          // also come from the compositing check while freezing the geometry.
          const time = Object.getOwnPropertyDescriptor(Animation.prototype, "currentTime")!;
          let count = 0;
          Object.defineProperty(animation, "currentTime", {
            get: time.get,
            set(value) {
              if (value === 0.5) count++;
              time.set!.call(this, value);
            },
          });
          const specs = await probe.probeBorderlineShadows("escape");
          for (const spec of specs) probe.resolveBorderlineShadow(spec.id, true);
          const confirmed = count;
          await probe.settleEscapeMotion(50);
          return [specs.length, confirmed, count];
        });
        expect(reads).toEqual([1, 2, 2]);
      } finally {
        await page.close();
      }
    }, 15_000);

    test("samples a verified exit only once while settling the same running animation", async () => {
      const b = await engine.ensureBrowser() as Browser;
      const page = await b.newPage();
      try {
        await page.setContent(dialog(""));
        await page.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
        const reads = await page.evaluate(async () => {
          const probe = window.__kikuProbe;
          document.querySelector<HTMLElement>("#trigger")!.click();
          probe.rememberEscapePanel("#trigger", "aria", "dialog", "#panel", 1, 0, 350);
          const animation = document.querySelector("#panel")!.animate([{ opacity: 1 }, { opacity: .2 }], 800);
          const effect = animation.effect as KeyframeEffect;
          const getKeyframes = effect.getKeyframes.bind(effect);
          let count = 0;
          effect.getKeyframes = () => { count++; return getKeyframes(); };
          await probe.probeBorderlineShadows("escape");
          const afterScan = count;
          await probe.settleEscapeMotion(50);
          return [afterScan, count];
        });
        expect(reads).toEqual([1, 1]);
      } finally {
        await page.close();
      }
    }, 15_000);

    test("keeps in-page Escape closure evidence when settle RPC arrives after 350ms", () => withIsolatedEngine(async testEngine => {
      const b = await testEngine.ensureBrowser() as Browser;
      const tmpCtx = await b.newContext();
      const tmpPage = await tmpCtx.newPage();
      const proto = Object.getPrototypeOf(tmpPage) as {
        evaluate: (...args: unknown[]) => Promise<unknown>;
      };
      await tmpCtx.close();
      const origEvaluate = proto.evaluate;
      let hits = 0;
      proto.evaluate = async function (...args: unknown[]) {
        const fn = args[0];
        if (typeof fn === "function" && fn.toString().includes('probeBorderlineShadows("escape"')) {
          hits++;
          await Bun.sleep(400);
        }
        return origEvaluate.apply(this, args);
      };
      try {
        for (const [label, exitScript, expected] of [
          [
            "hidden-immediate",
            "panel.firstElementChild.focus(); trigger.setAttribute('aria-expanded','false'); panel.style.visibility='hidden'; window.recordClose?.(); panel.animate([{opacity:1},{opacity:.5}], 800).finished.then(() => close());",
            ["FOCUS_NOT_RESTORED", "REDUCED_MOTION_IGNORED"],
          ],
          [
            "hidden-at-150ms",
            'panel.animate([{opacity:1},{opacity:.5}], 800).finished.then(() => close()); setTimeout(() => { trigger.setAttribute("aria-expanded","false"); panel.style.visibility="hidden"; window.recordClose?.(); trigger.focus(); }, 150);',
            ["REDUCED_MOTION_IGNORED"],
          ],
          [
            "late-at-365ms",
            'panel.animate([{opacity:1},{opacity:.5}], 800).finished.then(() => close()); setTimeout(() => { trigger.setAttribute("aria-expanded","false"); panel.style.visibility="hidden"; window.recordClose?.(); trigger.focus(); }, 365);',
            ["ESCAPE_NOT_CLOSED", "REDUCED_MOTION_IGNORED"],
          ],
        ] as const) {
          const report = await timedEscape(testEngine, label === "late-at-365ms" ? "late" : "timely", dialog(exitScript), doc => {
            hits = 0;
            return verifyFixture(doc, ["1280x800"], 10_000, testEngine);
          });
          expect(hits, label).toBe(1);
          expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
          const codes = report.violations
            .map(v => v.code)
            .filter(c => c === "REDUCED_MOTION_IGNORED" || c === "ESCAPE_NOT_CLOSED" || c === "FOCUS_NOT_RESTORED");
          expect(codes, label).toEqual([...expected]);
        }
      } finally {
        proto.evaluate = origEvaluate;
      }
    }), 45_000);

    test("retains a visible exit that finishes before the delayed Escape observation frame", async () => {
      const fixture = dialog(`
        const anim = panel.animate([{ opacity: 1 }, { opacity: .2 }], 180);
        // The first paint can be the only one before the observation timer gets its turn.
        requestAnimationFrame(() => anim.finish());
        const probe = window.__kikuProbe;
        const settle = probe.settleEscapeMotion;
        probe.settleEscapeMotion = async ms => {
          await anim.finished;
          setTimeout(() => close(), 0);
          return settle(ms);
        };
      `);
      const report = await timedEscape(engine, "timely", fixture, doc => verifyFixture(doc));
      const findings = motionFindings(report);
      expect(findings.map(v => v.code)).toEqual(["REDUCED_MOTION_IGNORED"]);
      expect(findings[0]?.measured.durationMs).toBe(180);
    }, 20_000);

    test("a timed-out shadow screenshot cannot turn a timely Escape close into an error", () => withIsolatedEngine(async isolated => {
      const browser = await isolated.ensureBrowser() as Browser;
      let interrupted = false;
      browser.on("context", context => context.on("page", page => {
        if (page.viewportSize()?.width !== 160) return;
        const screenshot = page.screenshot.bind(page);
        page.screenshot = async options => {
          // Let the blank reference through. Fail only the first measurement.
          if (options?.timeout && !interrupted) {
            interrupted = true;
            throw new Error("Timeout while measuring isolated paint");
          }
          return screenshot(options);
        };
      }));
      const fixture = dialog(coldShadowExit,
        '<div class="cold-sh" style="width:32px;height:32px;box-shadow:2px 0 2px -2px red"></div>');
      const result = await timedEscape(isolated, "timely", fixture, doc => verifyFixture(doc, ["1280x800"], 10_000, isolated));
      expect(interrupted).toBe(true);
      expect(result.violations.filter(v => v.code === "ESCAPE_NOT_CLOSED" || v.code === "FOCUS_NOT_RESTORED")).toEqual([]);
      expect(result.violations.find(v => v.code === "REDUCED_MOTION_IGNORED")?.measured.durationMs).toBe(180);
    }), 30_000);

    test("anchors the 350ms Escape settle cap to key delivery rather than pre-press driver latency", () => withIsolatedEngine(async testEngine => {
      const b = await testEngine.ensureBrowser() as Browser;
      const tmpCtx = await b.newContext();
      const tmpPage = await tmpCtx.newPage();
      const kbProto = Object.getPrototypeOf(tmpPage.keyboard) as {
        press: (key: string, ...args: unknown[]) => Promise<unknown>;
      };
      await tmpCtx.close();
      const origPress = kbProto.press;
      let hits = 0;
      kbProto.press = async function (key: string, ...args: unknown[]) {
        if (key === "Escape") {
          hits++;
          await Bun.sleep(220);
        }
        return origPress.apply(this, [key, ...args]);
      };
      try {
        for (const [label, exitScript, content, duration, expected] of [
          [
            "borderline-180ms",
            coldShadowExit,
            '<div class="cold-sh" style="width:32px;height:32px;box-shadow:2px 0 2px -2px red"></div>',
            180,
            ["REDUCED_MOTION_IGNORED"],
          ],
          [
            "late-385ms",
            "panel.animate([{ opacity: 1 }, { opacity: 0.5 }], 385).finished.then(() => close());",
            "",
            385,
            ["ESCAPE_NOT_CLOSED", "REDUCED_MOTION_IGNORED"],
          ],
        ] as const) {
          const report = await timedEscape(testEngine, duration === 385 ? "late" : "timely", dialog(exitScript, content), doc => {
            hits = 0;
            return verifyFixture(doc, ["1280x800"], 10_000, testEngine);
          });
          expect(hits, label).toBe(1);
          expect(report.partial, JSON.stringify({ label, reasons: report.partialReasons })).toBe(false);
          const findings = motionFindings(report);
          expect(findings.map(v => v.code), label).toEqual([...expected]);
          expect(findings.find(v => v.code === "REDUCED_MOTION_IGNORED")?.measured.durationMs, label).toBe(duration);
        }
      } finally {
        kbProto.press = origPress;
      }
    }), 45_000);

    test("waits for post-animation close handlers when settleEscapeMotion enters after verified motion leaves running state", () => withIsolatedEngine(async testEngine => {
      let currentDoc = "";
      let gapHits = 0;
      const gapServer = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(req) {
          const url = new URL(req.url);
          if (url.pathname === "/gap-hit") {
            if (url.searchParams.get("inGap") === "1") gapHits++;
            return new Response("ok", { headers: { "Content-Type": "text/plain" } });
          }
          if (url.pathname === "/case") {
            return new Response(currentDoc, { headers: { "Content-Type": "text/html; charset=utf-8" } });
          }
          return new Response(null, { status: 404 });
        },
      });
      const makeGapDoc = (exitBody: string, extraCss = "") => dialog(
        `
          const origSettle = window.__kikuProbe.settleEscapeMotion;
          let settleCall = null;
          let animEnded = false;
          let scheduleClose = null;
          const fire = () => {
            if (!settleCall || !animEnded) return;
            const { ms, resolve } = settleCall;
            settleCall = null;
            const anims = panel.getAnimations({ subtree: true });
            const inGap = panel.isConnected && (anims.length === 0 || anims.every((a) => a.playState !== "running"));
            scheduleClose?.();
            Promise.all([
              Promise.resolve(origSettle(ms)),
              fetch("/gap-hit?inGap=" + (inGap ? "1" : "0")).catch(() => {}),
            ]).then(([res]) => resolve(res));
          };
          const onAnimEnded = (closeFn = null) => {
            animEnded = true;
            scheduleClose = closeFn;
            fire();
          };
          window.__kikuProbe.settleEscapeMotion = (ms) => new Promise((resolve) => {
            settleCall = { ms, resolve };
            // Once the probe has seen the exit, leave the 350 ms deadline for the real finish and close handlers.
            for (const animation of panel.querySelector('.sh').getAnimations()) {
              if (animation.playState === 'running') animation.finish();
            }
            fire();
          });
          ${exitBody}
        `,
        '<div class="sh" style="width:32px;height:32px;background:red"></div>',
        extraCss,
      );
      try {
        for (const [idx, [label, exitBody, extraCss, duration, expected]] of ([
          [
            "waapi-post-finish-gap",
            "panel.querySelector('.sh').animate([{ opacity: 1 }, { opacity: 0.2 }], 180).finished.then(() => onAnimEnded(() => setTimeout(() => close(), 0)));",
            "",
            180,
            ["REDUCED_MOTION_IGNORED"],
          ],
          [
            "css-post-finish-gap",
            "panel.querySelector('.sh').addEventListener('animationend', () => onAnimEnded(() => setTimeout(() => close(), 0)), { once: true }); panel.classList.add('closing');",
            "@keyframes gap-exit { to { opacity: 0.2; } } #panel.closing .sh { animation: gap-exit 180ms forwards; }",
            180,
            ["REDUCED_MOTION_IGNORED"],
          ],
          [
            "unclosed-after-post-finish-gap",
            "panel.querySelector('.sh').animate([{ opacity: 1 }, { opacity: 0.2 }], 180).finished.then(() => onAnimEnded());",
            "",
            180,
            ["ESCAPE_NOT_CLOSED", "REDUCED_MOTION_IGNORED"],
          ],
          [
            "delayed-close-after-short-motion",
            "panel.querySelector('.sh').animate([{ opacity: 1 }, { opacity: 0.2 }], 180).finished.then(() => onAnimEnded(() => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => close())))));",
            "",
            180,
            ["ESCAPE_NOT_CLOSED", "REDUCED_MOTION_IGNORED"],
          ],
        ] as const).entries()) {
          const verify = (doc: string, attempt: number) => {
            gapHits = 0;
            currentDoc = doc;
            const caseUrl = new URL(`/case?i=${idx}&attempt=${attempt}`, gapServer.url).href;
            return testEngine.verify({ url: caseUrl, viewports: ["1280x800"], timeoutBudgetMs: 10_000 });
          };
          const doc = makeGapDoc(exitBody, extraCss);
          // Closing three frames after a short exit misses the handler turn, independent of the cap.
          const report = label === "delayed-close-after-short-motion" ? await verify(doc, 1)
            : await timedEscape(testEngine, label === "unclosed-after-post-finish-gap" ? "late" : "timely", doc, verify);
          expect(gapHits, label).toBe(1);
          expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
          const findings = motionFindings(report);
          expect(findings.map(v => v.code), label).toEqual([...expected]);
          expect(findings.find(v => v.code === "REDUCED_MOTION_IGNORED")?.measured.durationMs, label).toBe(duration);
        }
      } finally {
        await gapServer.stop(true);
      }
    }), 60_000);

    test("waits for a timer turn when both post-finish frames run as microtasks", () => withIsolatedEngine(async isolated => {
      let gapHits = 0;
      await observeFixtureConsole(isolated, text => {
        if (text === "post-finish-gap") gapHits++;
      });
      for (const shouldClose of [true, false]) {
        const doc = dialog(`
          const probe = window.__kikuProbe;
          const origSettle = probe.settleEscapeMotion;
          const anim = panel.animate([{ opacity: 1 }, { opacity: 0.2 }], 180);
          probe.settleEscapeMotion = async ms => {
            if (anim.playState === "running") anim.finish();
            await anim.finished;
            if (panel.isConnected && !panel.getAnimations().some(a => a.playState === "running")) {
              console.log("post-finish-gap");
            }
            const raf = window.requestAnimationFrame;
            let frames = 0;
            window.requestAnimationFrame = fn => {
              if (++frames > 2) return raf.call(window, fn);
              queueMicrotask(() => fn(performance.now()));
              return -frames;
            };
            try {
              if (${shouldClose}) setTimeout(() => close(), 0);
              return await origSettle(ms);
            } finally {
              window.requestAnimationFrame = raf;
            }
          };
        `);
        const report = await timedEscape(isolated, shouldClose ? "timely" : "late", doc, measured => {
          gapHits = 0;
          return verifyFixture(measured, ["1280x800"], 10_000, isolated);
        });
        expect(gapHits).toBe(1);
        expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
        const findings = motionFindings(report);
        expect(findings.map(v => v.code)).toEqual(shouldClose
          ? ["REDUCED_MOTION_IGNORED"] : ["ESCAPE_NOT_CLOSED", "REDUCED_MOTION_IGNORED"]);
        expect(findings.find(v => v.code === "REDUCED_MOTION_IGNORED")?.measured.durationMs).toBe(180);
      }
    }), 40_000);

    test("settles uncached borderline Escape motion before running isolated shadow screenshots", () => withIsolatedEngine(async testEngine => {
      const b = await testEngine.ensureBrowser() as Browser;
      const origNewCtx = b.newContext.bind(b);
      let widgetPage: Page | null = null;
      b.newContext = async (opts?: Parameters<Browser["newContext"]>[0]) => {
        const ctx = await origNewCtx(opts);
        if (!opts?.viewport || opts.viewport.width !== 160) {
          const origNewPage = ctx.newPage.bind(ctx);
          ctx.newPage = async (...pa: Parameters<typeof origNewPage>) => {
            const p = await origNewPage(...pa);
            widgetPage = p;
            return p;
          };
        }
        return ctx;
      };
      const internals = testEngine as unknown as {
        measureIsolatedShadowPainted: (br: Browser, spec: unknown, maxDeadline?: number) => Promise<boolean | null>;
        shadowProbeCache: Map<string, boolean>;
      };
      const origMeasure = internals.measureIsolatedShadowPainted.bind(testEngine);
      let measureCalls = 0;
      internals.measureIsolatedShadowPainted = async (...args) => {
        measureCalls++;
        await widgetPage?.evaluate(() => {
          const end = performance.now() + 330;
          while (performance.now() < end) {}
        }).catch(() => {});
        return origMeasure(...args);
      };
      try {
        for (const [label, exitScript, content, expectedDuration, expected] of [
          [
            "painted-180ms-under-screenshot-stall",
            coldShadowExit,
            '<div class="cold-sh" style="width:32px;height:32px;box-shadow:2px 0 2px -2px red"></div>',
            180,
            ["REDUCED_MOTION_IGNORED"],
          ],
          [
            "clipped-300ms-under-screenshot-stall",
            "panel.querySelector('.clipped-sh').animate([{ opacity: 1 }, { opacity: 0.2 }], 300); setTimeout(() => close(), 215);",
            '<div class="clipped-sh" style="width:32px;height:32px;box-shadow:0 0 2px -4px red"></div>',
            null,
            ["ESCAPE_NOT_CLOSED"],
          ],
          [
            "late-365ms-under-screenshot-stall",
            "panel.querySelector('.cold-sh').animate([{ opacity: 1 }, { opacity: 0.2 }], 365).finished.then(() => close());",
            '<div class="cold-sh" style="width:32px;height:32px;box-shadow:2px 0 2px -2px red"></div>',
            365,
            ["ESCAPE_NOT_CLOSED", "REDUCED_MOTION_IGNORED"],
          ],
        ] as const) {
          const region = expectedDuration === null ? "no-motion" : expectedDuration === 365 ? "late" : "timely";
          const report = await timedEscape(testEngine, region, dialog(exitScript, content), doc => {
            internals.shadowProbeCache.clear();
            measureCalls = 0;
            return verifyFixture(doc, ["1280x800"], 10_000, testEngine);
          });
          expect(measureCalls, label).toBe(1);
          expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
          const findings = motionFindings(report);
          expect(findings.map(v => v.code), label).toEqual([...expected]);
          if (expectedDuration !== null) {
            expect(findings.find(v => v.code === "REDUCED_MOTION_IGNORED")?.measured.durationMs, label).toBe(expectedDuration);
          }
        }
      } finally {
        b.newContext = origNewCtx;
      }
    }), 45_000);

    describe("does not mask broken Escape closure with a hidden descendant", () => {
      // A slow runner must not share a single test timeout across dozens of independent browser visits.
      const caseTimeoutMs = 30_000;
      test.each([["visibility: hidden;"], ["opacity: 0;"]])("hidden CSS pseudo transition (%s)", async (pseudoHide) => {
        const hiddenPseudo = await verifyExit("no-motion", dialog(
          "panel.querySelector('.pseudo-dot').classList.add('pseudo-slide'); setTimeout(() => close(), 215);",
          '<span class="pseudo-dot"></span>',
          `@property --hidden-pseudo-x { syntax: '<length>'; inherits: true; initial-value: 0px; } #panel .pseudo-dot { --hidden-pseudo-x: 0px; transition: --hidden-pseudo-x 300ms linear; } #panel .pseudo-dot.pseudo-slide { --hidden-pseudo-x: 24px; } #panel .pseudo-dot::before { content: ''; ${pseudoHide} display: inline-block; width: 8px; height: 8px; background: #dc2626; transform: translateX(var(--hidden-pseudo-x)); }`,
        ));
        expect(hiddenPseudo.map(v => v.code)).toEqual(["ESCAPE_NOT_CLOSED"]);
      }, caseTimeoutMs);

      test.each([["contain: layout;"], ["content-visibility: auto;"]])("clipped fixed pseudo-element (%s)", async (cbRule) => {
        const trappedPseudo = await verifyExit("no-motion", dialog(
          "panel.querySelector('.layout-clip').animate([{ transform: 'rotate(0deg)' }, { transform: 'rotate(180deg)' }], { duration: 300, pseudoElement: '::before' }); setTimeout(() => close(), 215);",
          '<div class="layout-clip"></div>',
          `#panel .layout-clip { width: 0; height: 0; overflow: hidden; ${cbRule} } #panel .layout-clip::before { content: ''; position: fixed; top: 16px; left: 16px; width: 20px; height: 20px; background: #dc2626; }`,
        ));
        expect(trappedPseudo.map(v => v.code)).toEqual(["ESCAPE_NOT_CLOSED"]);
      }, caseTimeoutMs);

      const svgObjHiddenData = "data:image/svg+xml," + encodeURIComponent(
        "<svg xmlns='http://www.w3.org/2000/svg' width='20' height='20'><rect width='20' height='20' fill='#dc2626'/></svg>",
      );
      const subpixelHiddenMarkup = browser === "webkit"
        ? '<div class="empty-clip" style="width:0;height:0;overflow:hidden"><div style="position:fixed;top:16px;left:16px;width:20.4px;height:20.4px;background:#dc2626;transform:scale(20);transform-origin:0 0;clip-path:inset(10.1px)"></div></div>'
        : '<div class="empty-clip" style="width:0;height:0;overflow:hidden"><div style="position:fixed;top:16px;left:16px;width:19.6px;height:19.6px;background:#dc2626;transform:scale(20);transform-origin:0 0;clip-path:inset(9.9px)"></div></div>';
      const subpixelHiddenObjectMarkup = browser === "webkit"
        ? `<div class="empty-clip" style="width:0;height:0;overflow:hidden"><div style="position:fixed;top:16px;left:16px"><object data="${svgObjHiddenData}" style="width:20.4px;height:20.4px;transform:scale(20);transform-origin:0 0;clip-path:inset(10.1px)"></object></div></div>`
        : `<div class="empty-clip" style="width:0;height:0;overflow:hidden"><div style="position:fixed;top:16px;left:16px"><object data="${svgObjHiddenData}" style="width:19.6px;height:19.6px;transform:scale(20);transform-origin:0 0;clip-path:inset(9.9px)"></object></div></div>`;
      test.each([
        '<div class="empty-clip" style="width:0;height:0;overflow:hidden"><div style="position:fixed;top:16px;left:16px;width:0;height:0"><div style="width:20px;height:20px;background:#dc2626;clip-path:inset(50%)"></div></div></div>',
        '<div class="empty-clip" style="width:0;height:0;overflow:hidden"><span style="filter:brightness(.9)"><div style="position:fixed;top:16px;left:16px;width:20px;height:20px;background:#dc2626"></div></span></div>',
        '<div class="empty-clip" style="width:0;height:0;overflow:hidden"><div style="position:fixed;top:16px;left:16px;width:20px;height:20px;background:#dc2626;transform:scale(2);clip-path:inset(10px)"></div></div>',
        '<div class="empty-clip" style="width:0;height:0;overflow:hidden"><div style="position:fixed;top:16px;left:16px;width:20px;height:20px;padding:10px;background:#dc2626;clip-path:inset(10px) content-box"></div></div>',
        '<div class="empty-clip" style="width:0;height:0;overflow:hidden"><div style="position:fixed;top:16px;left:16px;transform:scale(3);transform-origin:0 0"><span style="clip-path:inset(30px)">Hi</span></div></div>',
        '<div style="transform:scale(3);transform-origin:0 0"><span class="empty-clip" style="clip-path:inset(30px)">Hi</span></div>',
        '<div class="empty-clip" style="width:32px;height:32px;box-shadow:0 0 0 4px transparent"></div>',
        '<div class="empty-clip" style="width:32px;height:32px;box-shadow:30px 0 2px -20px red"></div>',
        '<div class="empty-clip" style="width:32px;height:32px;box-shadow:0 0 2px -10px red"></div>',
        '<div class="empty-clip" style="width:32px;height:32px;border:16px solid transparent;box-sizing:border-box;box-shadow:inset 0 0 4px 4px red"></div>',
        '<div style="width:32px;height:32px;overflow:hidden"><div class="empty-clip" style="width:32px;height:32px;box-shadow:0 0 2px -1.5px red"></div></div>',
        '<div style="width:32px;height:32px;overflow:hidden"><div class="empty-clip" style="width:32px;height:32px;box-shadow:0 0 6px 4px red"></div></div>',
        '<div style="width:32px;height:64px;overflow:hidden"><div class="empty-clip" style="width:32px;height:32px;box-shadow:64px 4px 0 0 red"></div></div>',
        '<div style="width:32px;height:64px;overflow:hidden"><div class="empty-clip" style="width:32px;height:32px;transform:rotate(90deg);box-shadow:4px -64px 0 0 red"></div></div>',
        '<div style="position:fixed;top:160px;left:160px;width:32px;height:64px;overflow:hidden;transform:rotate(180deg);transform-origin:0 0;border-right:16px solid transparent"><div class="empty-clip" style="width:32px;height:32px;box-shadow:36px 0 0 0 red"></div></div>',
        '<div style="position:fixed;top:160px;left:160px;width:32px;height:64px;overflow:hidden;transform:rotate(45deg)"><div class="empty-clip" style="width:32px;height:32px;box-shadow:36px 0 0 0 red"></div></div>',
        '<div style="position:fixed;top:160px;left:160px;width:32px;height:64px;overflow:hidden;transform:rotate(45deg)"><div class="empty-clip" style="width:32px;height:32px;box-shadow:42px 0 4px 0 red"></div></div>',
        '<div style="position:fixed;top:160px;left:160px;width:64px;height:64px;overflow:hidden;border-radius:50%;transform:rotate(45deg)"><div class="empty-clip" style="width:8px;height:8px;box-shadow:-2px -2px 0 0 red"></div></div>',
        `<div style="position:fixed;top:160px;left:160px;width:64px;height:64px;border-radius:50%;overflow:hidden;transform:rotate(45deg)">${'<div style="width:64px;height:64px;overflow:hidden">'.repeat(6)}<div class="empty-clip" style="width:4px;height:4px;box-shadow:4px 0 0 0 red"></div>${'</div>'.repeat(6)}</div>`,
        ...(browser === "webkit"
          ? [
            '<div style="position:fixed;top:160px;left:160px;width:32px;height:40px;overflow:clip;overflow-clip-margin:20px;border-radius:4px;transform:rotate(45deg)"><div class="empty-clip" style="width:32px;height:32px;box-shadow:0 44px 2px 0 red"></div></div>',
            '<div style="position:fixed;top:160px;left:160px;width:32px;height:0;overflow:clip;overflow-clip-margin:20px;border-radius:4px"><div class="empty-clip" style="width:32px;height:12px;box-shadow:0 4px 0 0 red"></div></div>',
            ...(isMacWebKit
              ? []
              : ['<div style="position:fixed;top:160px;left:160px;width:32px;height:32px;overflow:hidden;transform:rotate(45deg)"><div class="empty-clip" style="width:32px;height:32px;box-shadow:0 32px 0 0 red"></div></div>']),
          ]
          : [
            '<div style="position:fixed;top:160px;left:160px;width:32px;height:32px;overflow:hidden;transform:rotate(45deg)"><div class="empty-clip" style="width:32px;height:32px;box-shadow:0 4px 0 0 red"></div></div>',
            '<div style="position:fixed;top:160px;left:160px;width:32px;height:32px;overflow:hidden;transform:rotate(45deg)"><div class="empty-clip" style="width:32px;height:32px;box-shadow:0 32px 0 0 red"></div></div>',
          ]),
        '<div style="position:fixed;top:160px;left:160px;width:32px;height:32px;overflow-x:clip;overflow-y:visible;transform:rotate(90deg)"><div class="empty-clip" style="width:32px;height:32px;box-shadow:36px 0 0 0 red"></div></div>',
        '<div style="width:32px;height:16px;overflow:hidden"><div class="empty-clip" style="width:32px;height:32px;box-shadow:inset 0 -10px 0 0 red"></div></div>',
        '<div class="empty-clip"><span style="display:contents;color:transparent;text-decoration:underline red">Hello</span></div>',
        subpixelHiddenMarkup,
        subpixelHiddenObjectMarkup,
      ].map((markup, i) => [i + 1, markup] as const))("clipped or unpainted element #%i", async (_i, emptyMarkup) => {
        const emptyClipPath = await verifyExit("no-motion", dialog(
          "panel.querySelector('.empty-clip').animate([{ opacity: 1 }, { opacity: 0.2 }], 300); setTimeout(() => close(), 215);",
          emptyMarkup,
        ));
        expect(emptyClipPath.map(v => v.code), emptyMarkup).toEqual(["ESCAPE_NOT_CLOSED"]);
      }, caseTimeoutMs);

      test.each([
        "content: ''; display: block; width: 32px; height: 32px; box-shadow: 30px 0 2px -20px red;",
        "content: ''; display: block; width: 32px; height: 32px; box-shadow: 0 0 2px -10px red;",
        'content: "" "";',
        'content: "" ""; padding-inline: 8px; background: #dc2626; font-size: 0; line-height: 0;',
        'content: "" ""; padding-inline: 8px; background: #dc2626; font-size: 0; line-height: 20px;',
        ...(browser === "webkit"
          ? ["content: ''; display: block; width: 32px; height: 32px; box-shadow: 0 0 2px -2px red;"]
          : [
            "content: ''; display: block; width: 32px; height: 32px; box-shadow: 0 0 1px -1px red;",
            'content: " "; white-space: pre; text-decoration: underline red;',
          ]),
      ].map((css, i) => [i + 1, css] as const))("unpainted pseudo-element #%i", async (_i, pseudoCss) => {
        const emptyPseudoShadow = await verifyExit("no-motion", dialog(
          "panel.querySelector('.pseudo-shadow').animate([{ opacity: 1 }, { opacity: 0.2 }], { duration: 300, pseudoElement: '::before' }); setTimeout(() => close(), 215);",
          '<div class="pseudo-shadow"></div>',
          `#panel .pseudo-shadow::before { ${pseudoCss} }`,
        ));
        expect(emptyPseudoShadow.map(v => v.code), pseudoCss).toEqual(["ESCAPE_NOT_CLOSED"]);
      }, caseTimeoutMs);

      // A rAF-moving sibling inside the same region must not fool isolated borderline-shadow verification.
      test("unpainted shadow with a moving sibling", async () => {
        const blankBorderlineShadow = browser === "webkit" ? "0 0 2px -2px red" : "0 0 1px -1px red";
        const rafSiblingEscape = await verifyExit("no-motion", dialog(
          "panel.querySelector('.shadow-only').animate([{ opacity: 1 }, { opacity: 0.2 }], 300); setTimeout(() => close(), 215);",
          `<div style="position:relative;width:64px;height:64px"><div class="shadow-only" style="position:absolute;inset:16px;width:32px;height:32px;box-shadow:${blankBorderlineShadow}"></div><div id="raf-sib" style="position:absolute;top:0;left:0;width:8px;height:8px;background:#1d4ed8"></div></div>`,
          "",
        ).replace(
          "</script>",
          "let rafTick = 0; (function step(){ const s = document.getElementById('raf-sib'); if (s) s.style.left = ((rafTick++ % 40)) + 'px'; requestAnimationFrame(step); })();</script>",
        ));
        expect(rafSiblingEscape.map(v => v.code)).toEqual(["ESCAPE_NOT_CLOSED"]);
      }, caseTimeoutMs);

      test.each([
        '<span class="hidden-child" style="visibility:hidden"></span>',
        '<div class="hidden-child" style="width:0;height:0"></div>',
        '<div class="hidden-child" style="width:0;height:0;contain:paint"><div style="width:20px;height:20px;background:#dc2626"></div></div>',
        '<div style="content-visibility:hidden"><div class="hidden-child" style="width:20px;height:20px;background:#dc2626"></div></div>',
      ].map((markup, i) => [i + 1, markup] as const))("hidden animated element #%i", async (_i, extraMarkup) => {
        const hiddenChild = await verifyExit("no-motion", dialog(
          "panel.querySelector('.hidden-child').animate([{ transform: 'translateX(0px)' }, { transform: 'translateX(24px)' }], 300); setTimeout(() => close(), 215);",
          extraMarkup,
        ));
        expect(hiddenChild.map(v => v.code), extraMarkup).toEqual(["ESCAPE_NOT_CLOSED"]);
      }, caseTimeoutMs);
    });

    test("does not let a stalled frame hide a late Escape closure without visible motion", async () => {
      const findings = await verifyExit("no-motion", dialog(`
        panel.querySelector('.empty-clip').animate([{ opacity: 1 }, { opacity: 0.2 }], 300);
        setTimeout(() => close(), 215);
        ${stallEscapeFrames}`,
        '<div class="empty-clip" style="width:32px;height:32px;box-shadow:0 0 0 4px transparent"></div>',
      ));
      expect(findings.map(v => v.code)).toEqual(["ESCAPE_NOT_CLOSED"]);
    });

    test("does not let a stalled frame hide a late tooltip dismissal", async () => {
      const findings = await verifyExit("no-motion", html(`
        <button id="trigger" aria-describedby="tip">Tooltip</button>
        <span id="tip" role="tooltip" hidden>Tooltip text</span>`, `
        #tip { position: absolute; top: 145px; left: 145px; padding: 8px; background: #18181b; color: white; }`, `
        const trigger = document.querySelector('#trigger');
        const tip = document.querySelector('#tip');
        trigger.onmouseenter = trigger.onfocus = () => { tip.hidden = false; };
        trigger.onmouseleave = trigger.onblur = () => { tip.hidden = true; };
        addEventListener('keydown', (event) => {
          if (event.key !== 'Escape' || tip.hidden) return;
          setTimeout(() => { tip.hidden = true; window.recordClose?.(); }, 215);
          ${stallEscapeFrames}
        });
      `));
      expect(findings.map(v => v.code)).toEqual(["ESCAPE_NOT_CLOSED"]);
    });

    if (browser === "webkit") {
      test("accepts Escape closure on the second paint frame inside the grace", async () => {
        const findings = await verifyExit("timely", dialog("requestAnimationFrame(() => requestAnimationFrame(() => close()));"));
        expect(findings).toEqual([]);
      });
    }

    test("keeps a timely Escape closure when the frame and deadline callbacks are delayed", async () => {
      const findings = await verifyExit("timely", dialog("close();").replace("</script>", `
        const timer = window.setTimeout;
        const raf = window.requestAnimationFrame;
        let slowCallbacks = false;
        window.addEventListener('keydown', event => {
          if (event.key === 'Escape' && !panel.hidden) slowCallbacks = true;
        }, true);
        window.setTimeout = (fn, ms, ...args) =>
          timer.call(window, fn, slowCallbacks && ms >= 80 && ms <= 120 ? ms + 180 : ms, ...args);
        window.requestAnimationFrame = fn => slowCallbacks
          ? timer.call(window, () => raf.call(window, fn), 230)
          : raf.call(window, fn);
      </script>`));
      expect(findings).toEqual([]);
    });

    // Closing a native popover changes :popover-open without an attribute mutation.
    // Hold the frame and deadline callbacks past the observation window.
    function nativePopover(onEscape = "") {
      return html(`
        <button id="trigger" popovertarget="panel">Details</button>
        <div id="panel" popover>Details</div>`, "", `
        const panel = document.querySelector("#panel");
        panel.addEventListener("beforetoggle", e => { if (e.newState === "closed") window.recordClose?.(); });
        const timer = window.setTimeout.bind(window);
        const raf = window.requestAnimationFrame.bind(window);
        let slow = false;
        window.addEventListener("keydown", event => {
          if (event.key === "Escape" && panel.matches(":popover-open")) {
            slow = true;
            ${onEscape}
          }
        }, true);
        window.setTimeout = (fn, ms, ...args) => timer(fn, slow && ms >= 80 && ms <= 120 ? ms + 190 : ms, ...args);
        window.requestAnimationFrame = fn => slow ? timer(() => raf(fn), 235) : raf(fn);
      `);
    }

    test("retains a timely native popover dismissal across delayed observation callbacks", async () => {
      const report = await timedEscape(engine, "timely", nativePopover(), doc => verifyFixture(doc));
      expect(report.summary.widgetsDiscovered).toBe(1);
      expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
      expect(report.violations.map(v => v.code)).not.toContain("ESCAPE_NOT_CLOSED");
    }, 20_000);

    test("a late native popover close after reopening cannot reuse the first dismissal", async () => {
      const findings = await verify(nativePopover(`
        timer(() => panel.showPopover(), 50);
        timer(() => panel.hidePopover(), 180);
      `), "escape-observation-timeout");
      expect(findings).toEqual([]);
    });

    test("reports a blocked Escape observation as partial instead of passing", async () => {
      const findings = await verify(dialog(`
        const deadline = performance.now() + 200;
        while (performance.now() < deadline) {}
        close();
      `), "escape-observation-timeout");
      expect(findings).toEqual([]);
    });

    test("reports page-wide reduced motion for painted ::before and fixed-escape children, and ignores zero-clipped ::before", async () => {
      for (const hostStyle of ["display: contents;", "visibility: hidden;"]) {
        const findings = await verify(html(
          '<span id="host"></span>',
          `#host { ${hostStyle} } #host::before { content: ''; visibility: visible; display: inline-block; width: 12px; height: 12px; background: #dc2626; animation: spin 500ms linear infinite; }`,
        ));
        expect(findings.map(v => v.code)).toEqual(["REDUCED_MOTION_IGNORED"]);
      }

      const fixedEscapePage = await verify(html(
        '<div id="fixed-wrap"><div id="fixed-dot"></div></div>',
        "@keyframes fade-loop { from { opacity: 1; } to { opacity: 0.2; } } #fixed-wrap { position: fixed; width: 0; height: 0; overflow: hidden; animation: fade-loop 500ms linear infinite; } #fixed-dot { position: fixed; top: 16px; left: 16px; width: 20px; height: 20px; background: #dc2626; }",
      ));
      expect(fixedEscapePage.map(v => v.code)).toEqual(["REDUCED_MOTION_IGNORED"]);

      const fixedChildSpinPage = await verify(html(
        '<div id="fixed-wrap"><div id="fixed-dot"></div></div>',
        "#fixed-wrap { position: fixed; width: 0; height: 0; overflow: hidden; } #fixed-dot { position: fixed; top: 16px; left: 16px; width: 20px; height: 20px; background: #dc2626; animation: spin 500ms linear infinite; }",
      ));
      expect(fixedChildSpinPage.map(v => v.code)).toEqual(["REDUCED_MOTION_IGNORED"]);

      const fixedSubtreePage = await verify(html(
        '<div id="fixed-wrap"><div id="fixed-shell"><div id="static-dot"></div></div></div>',
        "@keyframes fade-loop { from { opacity: 1; } to { opacity: 0.2; } } #fixed-wrap { width: 0; height: 0; overflow: hidden; animation: fade-loop 500ms linear infinite; } #fixed-shell { position: fixed; top: 16px; left: 16px; width: 0; height: 0; } #static-dot { width: 20px; height: 20px; background: #dc2626; }",
      ));
      expect(fixedSubtreePage.map(v => v.code)).toEqual(["REDUCED_MOTION_IGNORED"]);

      const inlineCvEscapePage = await verify(html(
        '<div id="fixed-wrap"><span id="inline-cv"><div id="fixed-dot"></div></span></div>',
        "@keyframes fade-loop { from { opacity: 1; } to { opacity: 0.2; } } #fixed-wrap { width: 0; height: 0; overflow: hidden; animation: fade-loop 500ms linear infinite; } #inline-cv { content-visibility: auto; } #fixed-dot { position: fixed; top: 16px; left: 16px; width: 20px; height: 20px; background: #dc2626; }",
      ));
      expect(inlineCvEscapePage.map(v => v.code)).toEqual(["REDUCED_MOTION_IGNORED"]);

      const bowtie33Page = "polygon(" + [
        "0% 0%", "100% 100%",
        ...Array.from({ length: 29 }, (_, i) => `${Math.round(((29 - i) / 30) * 100)}% 100%`),
        "0% 100%", "100% 0%",
      ].join(",") + ")";
      const retraced141Page = "polygon(evenodd," + [
        "0% 0%", "100% 0%", "100% 100%", "0% 100%",
        "0% 0%",
        ...Array.from({ length: 125 }, (_, i) => (i % 2 === 0 ? "50% 0%" : "0% 0%")),
        "0% 25%", "75% 25%", "75% 75%", "25% 75%", "25% 25%", "0% 25%",
        "0% 50%", "50% 50%", "50% 100%", "0% 100%", "0% 50%",
      ].join(",") + ")";
      const svgObjPageData = "data:image/svg+xml," + encodeURIComponent(
        "<svg xmlns='http://www.w3.org/2000/svg' width='20' height='20'><rect width='20' height='20' fill='#dc2626'/></svg>",
      );
      const subpixelVisibleCss = browser === "webkit"
        ? "#clip-dot { position: fixed; top: 16px; left: 16px; width: 19.6px; height: 19.6px; background: #dc2626; transform: scale(20); transform-origin: 0 0; clip-path: inset(9.9px); }"
        : "#clip-dot { position: fixed; top: 16px; left: 16px; width: 20.4px; height: 20.4px; background: #dc2626; transform: scale(20); transform-origin: 0 0; clip-path: inset(10.1px); }";
      const subpixelVisibleObjCss = browser === "webkit"
        ? "#clip-dot { width: 19.6px; height: 19.6px; transform: scale(20); transform-origin: 0 0; clip-path: inset(9.9px); }"
        : "#clip-dot { width: 20.4px; height: 20.4px; transform: scale(20); transform-origin: 0 0; clip-path: inset(10.1px); }";
      for (const [visibleBody, visibleClipCss] of [
        ['<div id="fixed-wrap"><div id="clip-dot"></div></div>', "#clip-dot { position: fixed; top: 16px; left: 16px; width: 20px; height: 20px; background: #dc2626; transform: scale(0.5); clip-path: inset(6px); }"],
        ['<div id="fixed-wrap"><div id="clip-dot"></div></div>', "#clip-dot { position: fixed; top: 16px; left: 16px; width: 20px; height: 20px; background: #dc2626; clip-path: polygon(0% 0%, 100% 100%, 0% 100%, 100% 0%); }"],
        ['<div id="fixed-wrap"><div id="clip-dot"></div></div>', `#clip-dot { position: fixed; top: 16px; left: 16px; width: 20px; height: 20px; background: #dc2626; clip-path: ${bowtie33Page}; }`],
        ['<div id="fixed-wrap"><div id="clip-dot"></div></div>', `#clip-dot { position: fixed; top: 16px; left: 16px; width: 40px; height: 40px; background: #dc2626; clip-path: ${retraced141Page}; }`],
        ['<div id="fixed-wrap"><div style="position:fixed;top:16px;left:16px"><span id="clip-dot">Hello</span></div></div>', "#clip-dot { width: 1px; height: 1px; clip-path: inset(4px); }"],
        ['<div id="fixed-wrap"><div style="position:fixed;top:16px;left:16px"><span style="display:contents">Hello</span></div></div>', ""],
        ['<div id="fixed-wrap"><div style="position:fixed;top:16px;left:16px;text-decoration:underline red"><span style="display:contents;color:transparent">Hello</span></div></div>', ""],
        ['<div id="fixed-wrap"><div style="position:fixed;top:16px;left:16px"><span style="display:inline;color:transparent;text-decoration:underline red">Hello</span></div></div>', ""],
        ['<div id="fixed-wrap"><div style="position:fixed;top:16px;left:16px;width:32px;height:32px;box-shadow:30px 0 2px -6px red"></div></div>', ""],
        ['<div id="fixed-wrap"><div style="position:fixed;top:16px;left:16px;width:32px;height:64px;overflow:hidden"><div style="width:32px;height:32px;transform:rotate(90deg);box-shadow:36px 4px 0 0 red"></div></div></div>', ""],
        ['<div id="fixed-wrap"><div style="position:fixed;top:16px;left:16px;width:32px;height:64px;overflow:hidden"><div style="width:32px;height:32px;transform:rotate(45deg);box-shadow:33px 0 0 0 red"></div></div></div>', ""],
        ['<div id="fixed-wrap"><div style="position:fixed;top:160px;left:160px;width:32px;height:64px;overflow:hidden;transform:rotate(180deg);transform-origin:0 0;border-right:16px solid transparent"><div style="width:32px;height:32px;box-shadow:0 36px 0 0 red"></div></div></div>', ""],
        ['<div id="fixed-wrap"><div style="position:fixed;top:160px;left:160px;width:32px;height:64px;overflow:hidden;transform:rotate(45deg)"><div style="width:32px;height:32px;box-shadow:0 36px 0 0 red"></div></div></div>', ""],
        ['<div id="fixed-wrap"><div style="position:fixed;top:160px;left:160px;width:32px;height:32px;overflow-x:clip;overflow-y:visible;transform:rotate(90deg)"><div style="width:32px;height:32px;box-shadow:0 36px 0 0 red"></div></div></div>', ""],
        ...(browser === "chromium"
          ? [
            ['<div id="fixed-wrap"><div style="position:fixed;top:160px;left:160px;width:32px;height:40px;overflow:clip;overflow-clip-margin:20px;border-radius:4px;transform:rotate(45deg)"><div style="width:32px;height:32px;box-shadow:0 44px 2px 0 red"></div></div></div>', ""] as const,
            ['<div id="fixed-wrap"><div style="position:fixed;top:160px;left:160px;width:32px;height:0;overflow:clip;overflow-clip-margin:20px;border-radius:4px"><div style="width:32px;height:12px;box-shadow:0 4px 0 0 red"></div></div></div>', ""] as const,
            ['<div id="fixed-wrap"><div style="position:fixed;top:160px;left:160px;width:32px;height:0;contain:paint;overflow-clip-margin:20px;border-radius:4px"><div style="width:32px;height:12px;box-shadow:0 4px 0 0 red"></div></div></div>', ""] as const,
          ]
          : [
            [
              isMacWebKit
                ? '<div id="fixed-wrap"><div style="position:fixed;top:160px;left:160px;width:32px;height:32px;overflow:hidden;transform:rotate(45deg)"><div style="width:32px;height:32px;box-shadow:0 32px 0 0 red"></div></div></div>'
                : '<div id="fixed-wrap"><div style="position:fixed;top:160px;left:160px;width:32px;height:33px;overflow:hidden;transform:rotate(45deg)"><div style="width:32px;height:32px;box-shadow:0 32px 0 0 red"></div></div></div>',
              "",
            ] as const,
          ]),
        ['<div id="fixed-wrap"><span id="pad-empty"></span></div>', '#pad-empty { position: fixed; top: 16px; left: 16px; } #pad-empty::before { content: "" ""; padding-inline: 8px; background: #dc2626; }'],
        ...(isMacWebKit
          ? [['<div id="fixed-wrap"><div style="position:fixed;top:16px;left:16px;width:32px;height:32px;box-shadow:0 0 1px -1px red"></div></div>', ""] as const]
          : [['<div id="fixed-wrap"><div style="position:fixed;top:16px;left:16px;width:32px;height:32px;box-shadow:0 0 2px -1.5px red"></div></div>', ""] as const]),
        ['<div id="fixed-wrap"><div id="clip-dot"></div></div>', subpixelVisibleCss],
        [`<div id="fixed-wrap"><div style="position:fixed;top:16px;left:16px"><object id="clip-dot" data="${svgObjPageData}"></object></div></div>`, subpixelVisibleObjCss],
      ] as const) {
        const res = await verify(html(
          visibleBody,
          `@keyframes fade-loop { from { opacity: 1; } to { opacity: 0.2; } } #fixed-wrap { width: 0; height: 0; overflow: hidden; animation: fade-loop 500ms linear infinite; } ${visibleClipCss}`,
        ));
        expect(res.map(v => v.code), `${visibleBody} ${visibleClipCss}`).toEqual(["REDUCED_MOTION_IGNORED"]);
      }

      const subpixelHiddenCss = browser === "webkit"
        ? "#clipped-dot { position: fixed; top: 16px; left: 16px; width: 20.4px; height: 20.4px; background: #dc2626; transform: scale(20); transform-origin: 0 0; clip-path: inset(10.1px); }"
        : "#clipped-dot { position: fixed; top: 16px; left: 16px; width: 19.6px; height: 19.6px; background: #dc2626; transform: scale(20); transform-origin: 0 0; clip-path: inset(9.9px); }";
      const subpixelHiddenObjCss = browser === "webkit"
        ? "#clipped-dot { width: 20.4px; height: 20.4px; transform: scale(20); transform-origin: 0 0; clip-path: inset(10.1px); }"
        : "#clipped-dot { width: 19.6px; height: 19.6px; transform: scale(20); transform-origin: 0 0; clip-path: inset(9.9px); }";
      for (const [hiddenBody, hiddenCss] of [
        ['<div id="fixed-wrap"><span style="filter:brightness(.9)"><div id="clipped-dot"></div></span></div>', "#clipped-dot { position: fixed; top: 16px; left: 16px; width: 20px; height: 20px; background: #dc2626; }"],
        ['<div id="fixed-wrap"><div id="fixed-shell"><div id="clipped-dot"></div></div></div>', "#fixed-shell { position: fixed; top: 16px; left: 16px; width: 0; height: 0; } #clipped-dot { width: 20px; height: 20px; background: #dc2626; clip-path: inset(50%); }"],
        ['<div id="fixed-wrap"><div id="clipped-dot"></div></div>', "#clipped-dot { position: fixed; top: 16px; left: 16px; width: 20px; height: 20px; background: #dc2626; transform: scale(2); clip-path: inset(10px); }"],
        ['<div id="fixed-wrap"><div id="clipped-dot"></div></div>', "#clipped-dot { position: fixed; top: 16px; left: 16px; width: 20px; height: 20px; padding: 10px; background: #dc2626; clip-path: inset(10px) content-box; }"],
        ['<div id="fixed-wrap"><div style="position:fixed;top:16px;left:16px;transform:scale(3);transform-origin:0 0"><span id="clipped-dot">Hi</span></div></div>', "#clipped-dot { clip-path: inset(30px); }"],
        ['<div id="fixed-wrap"><div style="position:fixed;top:16px;left:16px;width:32px;height:32px;box-shadow:0 0 0 4px transparent"></div></div>', ""],
        ['<div id="fixed-wrap"><div style="position:fixed;top:16px;left:16px;width:32px;height:32px;box-shadow:30px 0 2px -20px red"></div></div>', ""],
        ['<div id="fixed-wrap"><div style="position:fixed;top:16px;left:16px;width:32px;height:32px;box-shadow:0 0 2px -10px red"></div></div>', ""],
        ['<div id="fixed-wrap"><div style="position:fixed;top:16px;left:16px;width:32px;height:32px;border:16px solid transparent;box-sizing:border-box;box-shadow:inset 0 0 4px 4px red"></div></div>', ""],
        ['<div id="fixed-wrap"><div style="position:fixed;top:16px;left:16px;width:32px;height:32px;overflow:hidden"><div style="width:32px;height:32px;box-shadow:0 0 2px -1.5px red"></div></div></div>', ""],
        ['<div id="fixed-wrap"><div style="position:fixed;top:16px;left:16px;width:32px;height:32px;overflow:hidden"><div style="width:32px;height:32px;box-shadow:0 0 6px 4px red"></div></div></div>', ""],
        ['<div id="fixed-wrap"><div style="position:fixed;top:16px;left:16px;width:32px;height:64px;overflow:hidden"><div style="width:32px;height:32px;box-shadow:64px 4px 0 0 red"></div></div></div>', ""],
        ['<div id="fixed-wrap"><div style="position:fixed;top:16px;left:16px;width:32px;height:64px;overflow:hidden"><div style="width:32px;height:32px;transform:rotate(90deg);box-shadow:4px -64px 0 0 red"></div></div></div>', ""],
        ['<div id="fixed-wrap"><div style="position:fixed;top:160px;left:160px;width:32px;height:64px;overflow:hidden;transform:rotate(180deg);transform-origin:0 0;border-right:16px solid transparent"><div style="width:32px;height:32px;box-shadow:36px 0 0 0 red"></div></div></div>', ""],
        ['<div id="fixed-wrap"><div style="position:fixed;top:160px;left:160px;width:32px;height:64px;overflow:hidden;transform:rotate(45deg)"><div style="width:32px;height:32px;box-shadow:36px 0 0 0 red"></div></div></div>', ""],
        ['<div id="fixed-wrap"><div style="position:fixed;top:160px;left:160px;width:32px;height:64px;overflow:hidden;transform:rotate(45deg)"><div style="width:32px;height:32px;box-shadow:42px 0 4px 0 red"></div></div></div>', ""],
        ['<div id="fixed-wrap"><div style="position:fixed;top:160px;left:160px;width:64px;height:64px;overflow:hidden;border-radius:50%;transform:rotate(45deg)"><div style="width:8px;height:8px;box-shadow:-2px -2px 0 0 red"></div></div></div>', ""],
        [`<div id="fixed-wrap"><div style="position:fixed;top:160px;left:160px;width:64px;height:64px;border-radius:50%;overflow:hidden;transform:rotate(45deg)">${'<div style="width:64px;height:64px;overflow:hidden">'.repeat(6)}<div style="width:4px;height:4px;box-shadow:4px 0 0 0 red"></div>${'</div>'.repeat(6)}</div></div>`, ""],
        ...(browser === "webkit"
          ? [
            ['<div id="fixed-wrap"><div style="position:fixed;top:160px;left:160px;width:32px;height:40px;overflow:clip;overflow-clip-margin:20px;border-radius:4px;transform:rotate(45deg)"><div style="width:32px;height:32px;box-shadow:0 44px 2px 0 red"></div></div></div>', ""] as const,
            ['<div id="fixed-wrap"><div style="position:fixed;top:160px;left:160px;width:32px;height:0;overflow:clip;overflow-clip-margin:20px;border-radius:4px"><div style="width:32px;height:12px;box-shadow:0 4px 0 0 red"></div></div></div>', ""] as const,
            ...(isMacWebKit
              ? []
              : [['<div id="fixed-wrap"><div style="position:fixed;top:160px;left:160px;width:32px;height:32px;overflow:hidden;transform:rotate(45deg)"><div style="width:32px;height:32px;box-shadow:0 32px 0 0 red"></div></div></div>', ""] as const]),
          ]
          : [
            ['<div id="fixed-wrap"><div style="position:fixed;top:160px;left:160px;width:32px;height:32px;overflow:hidden;transform:rotate(45deg)"><div style="width:32px;height:32px;box-shadow:0 4px 0 0 red"></div></div></div>', ""] as const,
            ['<div id="fixed-wrap"><div style="position:fixed;top:160px;left:160px;width:32px;height:32px;overflow:hidden;transform:rotate(45deg)"><div style="width:32px;height:32px;box-shadow:0 32px 0 0 red"></div></div></div>', ""] as const,
          ]),
        ['<div id="fixed-wrap"><div style="position:fixed;top:160px;left:160px;width:32px;height:32px;overflow-x:clip;overflow-y:visible;transform:rotate(90deg)"><div style="width:32px;height:32px;box-shadow:36px 0 0 0 red"></div></div></div>', ""],
        ['<div id="fixed-wrap"><div style="position:fixed;top:16px;left:16px;width:32px;height:16px;overflow:hidden"><div style="width:32px;height:32px;box-shadow:inset 0 -10px 0 0 red"></div></div></div>', ""],
        ['<div id="fixed-wrap"><div style="position:fixed;top:16px;left:16px"><span style="display:contents;color:transparent;text-decoration:underline red">Hello</span></div></div>', ""],
        ['<div id="fixed-wrap"><div id="pseudo-collapsed"></div></div>', "#pseudo-collapsed { position: fixed; top: 16px; left: 16px; } #pseudo-collapsed::before { content: ''; display: block; width: 32px; height: 32px; box-shadow: 30px 0 2px -20px red; }"],
        ['<div id="fixed-wrap"><div id="pseudo-empty2"></div></div>', '#pseudo-empty2 { position: fixed; top: 16px; left: 16px; } #pseudo-empty2::before { content: "" ""; background: #dc2626; }'],
        ['<div id="fixed-wrap"><span id="pseudo-fs0"></span></div>', '#pseudo-fs0 { position: fixed; top: 16px; left: 16px; } #pseudo-fs0::before { content: "" ""; padding-inline: 8px; background: #dc2626; font-size: 0; line-height: 0; }'],
        ['<div id="fixed-wrap"><span id="pseudo-fs0-lh20"></span></div>', '#pseudo-fs0-lh20 { position: fixed; top: 16px; left: 16px; } #pseudo-fs0-lh20::before { content: "" ""; padding-inline: 8px; background: #dc2626; font-size: 0; line-height: 20px; }'],
        ...(browser === "webkit"
          ? [['<div id="fixed-wrap"><div style="position:fixed;top:16px;left:16px;width:32px;height:32px;box-shadow:0 0 2px -2px red"></div></div>', ""] as const]
          : [
            ['<div id="fixed-wrap"><div style="position:fixed;top:16px;left:16px;width:32px;height:32px;box-shadow:0 0 1px -1px red"></div></div>', ""] as const,
            ['<div id="fixed-wrap"><div id="ws-blink"></div></div>', '#ws-blink { position: fixed; top: 16px; left: 16px; } #ws-blink::before { content: " "; white-space: pre; text-decoration: underline red; }'] as const,
          ]),
        ['<div id="fixed-wrap"><div id="clipped-dot"></div></div>', subpixelHiddenCss],
        [`<div id="fixed-wrap"><div style="position:fixed;top:16px;left:16px"><object id="clipped-dot" data="${svgObjPageData}"></object></div></div>`, subpixelHiddenObjCss],
      ] as const) {
        const res = await verify(html(
          hiddenBody,
          `@keyframes fade-loop { from { opacity: 1; } to { opacity: 0.2; } } #fixed-wrap { width: 0; height: 0; overflow: hidden; animation: fade-loop 500ms linear infinite; } ${hiddenCss}`,
        ));
        expect(res).toEqual([]);
      }

      if (browser === "webkit") {
        const wsPage = await verify(html(
          '<span id="ws-pre"></span>',
          '@keyframes fade-loop { from { opacity: 1; } to { opacity: 0.2; } } #ws-pre::before { content: " "; white-space: pre; text-decoration: underline red; animation: fade-loop 500ms linear infinite; }',
        ));
        expect(wsPage.map(v => v.code)).toEqual(["REDUCED_MOTION_IGNORED"]);
      }

      const rafBlankShadow = browser === "webkit" ? "0 0 2px -2px red" : "0 0 1px -1px red";
      const rafSiblingPage = await verify(html(
        `<div id="raf-shadow" style="position:fixed;top:16px;left:16px;width:32px;height:32px;box-shadow:${rafBlankShadow}"></div><div id="raf-mover" style="position:fixed;top:16px;left:16px;width:8px;height:8px;background:#1d4ed8"></div>`,
        "@keyframes fade-loop { from { opacity: 1; } to { opacity: 0.2; } } #raf-shadow { animation: fade-loop 500ms linear infinite; }",
        "let tick = 0; (function move(){ document.getElementById('raf-mover').style.left = (16 + (tick++ % 24)) + 'px'; requestAnimationFrame(move); })();",
      ));
      expect(rafSiblingPage).toEqual([]);

      const cvAutoTrappedPage = await verify(html(
        '<div id="cv-wrap"><div id="cv-fixed"></div></div>',
        "@keyframes fade-loop { from { opacity: 1; } to { opacity: 0.2; } } #cv-wrap { width: 0; height: 0; overflow: hidden; content-visibility: auto; } #cv-fixed { position: fixed; top: 16px; left: 16px; width: 20px; height: 20px; background: #dc2626; animation: fade-loop 500ms linear infinite; }",
      ));
      expect(cvAutoTrappedPage).toEqual([]);

      const clipped = await verify(html(
        '<div id="clipped-host"></div>',
        "#clipped-host { width: 0; height: 0; overflow: hidden; } #clipped-host::before { content: ''; display: inline-block; width: 12px; height: 12px; background: #dc2626; animation: spin 500ms linear infinite; }",
      ));
      expect(clipped).toEqual([]);
    }, 60_000);

    test("does not reuse initial-page borderline shadow cache when an element moves into or out of a rotated clip before Escape", async () => {
      for (const hiddenTop of ["29px", "28.5px"]) {
        // Visible at initial page -> moved out of 45deg clip before Escape (215ms delayed close must still report ESCAPE_NOT_CLOSED).
        const visToHidden = await verifyExit("no-motion", html(`
          <button id="trigger" aria-haspopup="dialog" aria-controls="panel" aria-expanded="false">Details</button>
          <div id="panel" role="dialog" aria-label="Details" aria-modal="true" style="position:fixed;inset:120px auto auto 32px;padding:20px;background:white">
            <button id="inside">Continue</button>
            <div id="clip-wrap" style="position:relative;margin:48px;width:32px;height:64px;overflow:hidden;transform:rotate(45deg)">
              <div id="mover" style="position:absolute;left:0;top:0;width:32px;height:32px;box-shadow:0 36px 0 0 red"></div>
            </div>
          </div>`,
          "@keyframes init-fade { from { opacity: 1; } to { opacity: 0.4; } } #mover.init-anim { animation: init-fade 500ms linear infinite; }", `
          const trigger = document.querySelector('#trigger');
          const panel = document.querySelector('#panel');
          const mover = document.querySelector('#mover');
          mover.classList.add('init-anim');
          trigger.onclick = () => {
            trigger.setAttribute('aria-expanded', 'true');
            mover.classList.remove('init-anim');
            mover.style.top = '${hiddenTop}';
            panel.firstElementChild.focus();
          };
          function close() { panel.remove(); window.recordClose?.(); trigger.setAttribute('aria-expanded', 'false'); trigger.focus(); }
          addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && panel.isConnected) {
              mover.animate([{ opacity: 1 }, { opacity: 0.2 }], 310);
              setTimeout(() => close(), 215);
            }
          });
        `));
        expect(visToHidden.filter(v => v.code === "ESCAPE_NOT_CLOSED").length).toBe(1);
        expect(visToHidden.filter(v => v.code === "REDUCED_MOTION_IGNORED" && v.measured.durationMs === 310)).toEqual([]);

        // Hidden (0px) at initial page -> moved into 45deg clip before Escape (180ms real exit must settle cleanly).
        const hiddenToVis = await verifyExit("timely", html(`
          <button id="trigger" aria-haspopup="dialog" aria-controls="panel" aria-expanded="false">Details</button>
          <div id="panel" role="dialog" aria-label="Details" aria-modal="true" style="position:fixed;inset:120px auto auto 32px;padding:20px;background:white">
            <button id="inside">Continue</button>
            <div id="clip-wrap" style="position:relative;margin:48px;width:32px;height:64px;overflow:hidden;transform:rotate(45deg)">
              <div id="mover" style="position:absolute;left:0;top:${hiddenTop};width:32px;height:32px;box-shadow:0 36px 0 0 red"></div>
            </div>
          </div>`,
          "@keyframes init-fade { from { opacity: 1; } to { opacity: 0.4; } } #mover.init-anim { animation: init-fade 500ms linear infinite; }", `
          const trigger = document.querySelector('#trigger');
          const panel = document.querySelector('#panel');
          const mover = document.querySelector('#mover');
          mover.classList.add('init-anim');
          trigger.onclick = () => {
            trigger.setAttribute('aria-expanded', 'true');
            mover.classList.remove('init-anim');
            mover.style.top = '0px';
            panel.firstElementChild.focus();
          };
          function close() { panel.remove(); window.recordClose?.(); trigger.setAttribute('aria-expanded', 'false'); trigger.focus(); }
          addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && panel.isConnected) {
              ${closeAtAnimationEnd("mover.animate([{ opacity: 1 }, { opacity: 0.2 }], 180)")}
            }
          });
        `));
        expect(hiddenToVis.map(v => v.code)).toEqual(["REDUCED_MOTION_IGNORED"]);
        expect(hiddenToVis[0]?.measured.durationMs).toBe(180);
      }

      // Exact 1/64px LayoutUnit boundary: 28.484375px (macOS WebKit) / 27.484375px (Chromium & Linux WebKitGTK) still paints inside the 45deg clip.
      const subpixelVisibleTop = isMacWebKit ? "28.484375px" : "27.484375px";
      const subpixelBoundary = await verifyExit("timely", html(`
        <button id="trigger" aria-haspopup="dialog" aria-controls="panel" aria-expanded="false">Details</button>
        <div id="panel" role="dialog" aria-label="Details" aria-modal="true" style="position:fixed;inset:120px auto auto 32px;padding:20px;background:white">
          <button id="inside">Continue</button>
          <div id="clip-wrap" style="position:relative;margin:48px;width:32px;height:64px;overflow:hidden;transform:rotate(45deg)">
            <div id="mover" style="position:absolute;left:0;top:${subpixelVisibleTop};width:32px;height:32px;box-shadow:0 36px 0 0 red"></div>
          </div>
        </div>`,
        "@keyframes init-fade { from { opacity: 1; } to { opacity: 0.4; } } #mover.init-anim { animation: init-fade 500ms linear infinite; }", `
        const trigger = document.querySelector('#trigger');
        const panel = document.querySelector('#panel');
        const mover = document.querySelector('#mover');
        mover.classList.add('init-anim');
        trigger.onclick = () => {
          trigger.setAttribute('aria-expanded', 'true');
          mover.classList.remove('init-anim');
          panel.firstElementChild.focus();
        };
        function close() { panel.remove(); window.recordClose?.(); trigger.setAttribute('aria-expanded', 'false'); trigger.focus(); }
        addEventListener('keydown', (e) => {
          if (e.key === 'Escape' && panel.isConnected) {
            ${closeAtAnimationEnd("mover.animate([{ opacity: 1 }, { opacity: 0.2 }], 180)")}
          }
        });
      `));
      expect(subpixelBoundary.filter(v => v.code === "ESCAPE_NOT_CLOSED")).toEqual([]);
      expect(subpixelBoundary.filter(v => v.code === "REDUCED_MOTION_IGNORED").map(v => Number(v.measured.durationMs)).sort((a, b) => a - b)).toEqual([180, 500]);

      // Ancestor fractional layout top (120.5px on macOS WebKit -> visible at 28.5px) and child sub-degree transform (rotate(.02deg) at 27.515625px on Chromium / Linux WebKit -> 0px).
      if (isMacWebKit) {
        const halfPxPanel = await verifyExit("timely", html(`
          <button id="trigger" aria-haspopup="dialog" aria-controls="panel" aria-expanded="false">Details</button>
          <div id="panel" role="dialog" aria-label="Details" aria-modal="true" style="position:fixed;inset:120.5px auto auto 32px;padding:20px;background:white">
            <button id="inside">Continue</button>
            <div id="clip-wrap" style="position:relative;margin:48px;width:32px;height:64px;overflow:hidden;transform:rotate(45deg)">
              <div id="mover" style="position:absolute;left:0;top:28.5px;width:32px;height:32px;box-shadow:0 36px 0 0 red"></div>
            </div>
          </div>`,
          "@keyframes init-fade { from { opacity: 1; } to { opacity: 0.4; } } #mover.init-anim { animation: init-fade 500ms linear infinite; }", `
          const trigger = document.querySelector('#trigger');
          const panel = document.querySelector('#panel');
          const mover = document.querySelector('#mover');
          mover.classList.add('init-anim');
          trigger.onclick = () => { trigger.setAttribute('aria-expanded', 'true'); mover.classList.remove('init-anim'); panel.firstElementChild.focus(); };
          function close() { panel.remove(); window.recordClose?.(); trigger.setAttribute('aria-expanded', 'false'); trigger.focus(); }
          addEventListener('keydown', (e) => { if (e.key === 'Escape' && panel.isConnected) { ${closeAtAnimationEnd("mover.animate([{ opacity: 1 }, { opacity: 0.2 }], 180)")} } });
        `));
        expect(halfPxPanel.filter(v => v.code === "ESCAPE_NOT_CLOSED")).toEqual([]);
        expect(halfPxPanel.filter(v => v.code === "REDUCED_MOTION_IGNORED").map(v => Number(v.measured.durationMs)).sort((a, b) => a - b)).toEqual([180, 500]);
      } else {
        const makeMicroRotDoc = (topCss: string, hiddenMode: boolean) => html(`
          <button id="trigger" aria-haspopup="dialog" aria-controls="panel" aria-expanded="false">Details</button>
          <div id="panel" role="dialog" aria-label="Details" aria-modal="true" style="position:fixed;inset:120px auto auto 32px;padding:20px;background:white">
            <button id="inside">Continue</button>
            <div id="clip-wrap" style="position:relative;margin:48px;width:32px;height:64px;overflow:hidden;transform:rotate(45deg)">
              <div id="mover" style="position:absolute;left:0;top:${topCss};width:32px;height:32px;transform:rotate(.02deg);box-shadow:0 36px 0 0 red"></div>
            </div>
          </div>`,
          "@keyframes init-fade { from { opacity: 1; } to { opacity: 0.4; } } #mover.init-anim { animation: init-fade 500ms linear infinite; }", `
          const trigger = document.querySelector('#trigger');
          const panel = document.querySelector('#panel');
          const mover = document.querySelector('#mover');
          mover.classList.add('init-anim');
          trigger.onclick = () => { trigger.setAttribute('aria-expanded', 'true'); mover.classList.remove('init-anim'); panel.firstElementChild.focus(); };
          function close() { panel.remove(); window.recordClose?.(); trigger.setAttribute('aria-expanded', 'false'); trigger.focus(); }
          addEventListener('keydown', (e) => { if (e.key === 'Escape' && panel.isConnected) { ${
            hiddenMode
              ? "mover.animate([{ opacity: 1 }, { opacity: 0.2 }], 310); setTimeout(() => close(), 215);"
              : closeAtAnimationEnd("mover.animate([{ opacity: 1 }, { opacity: 0.2 }], 180)")
          } } });
        `);
        // Measure live ground-truth paint on the exact binary running this suite so oracle parity holds across Chromium/Skia and WebKitGTK/Cairo versions.
        const browserType = browser === "chromium" ? chromium : webkit;
        const execPath = resolveBrowserExecutable(browser, browserType.executablePath());
        await engine.close();
        const liveBrowser = await browserType.launch({
          headless: true,
          executablePath: execPath,
          ...(browser === "chromium"
            ? { ...chromiumSandboxOptions(process.getuid?.(), process.env.CI), args: ["--disable-gpu", "--disable-dev-shm-usage"] }
            : {}),
        });
        const measureLive = async (topCss: string) => {
          const doc = makeMicroRotDoc(topCss, true);
          const srv = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(doc, { headers: { "Content-Type": "text/html; charset=utf-8" } }) });
          const pg = await liveBrowser.newPage({ viewport: { width: 1280, height: 800 } });
          try {
            await pg.goto(srv.url.href);
            await pg.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
            const withShadow = await pg.screenshot();
            await pg.evaluate(() => { (document.querySelector("#mover") as HTMLElement).style.boxShadow = "none"; });
            await pg.evaluate(() => new Promise(r => requestAnimationFrame(r)));
            const withoutShadow = await pg.screenshot();
            return Buffer.compare(withShadow, withoutShadow) !== 0;
          } finally {
            await pg.close();
            await srv.stop(true);
          }
        };
        let live27515625 = false;
        let hiddenMicroTop = "27.515625px";
        try {
          live27515625 = await measureLive("27.515625px");
          if (live27515625) {
            for (const step of ["27.53125px", "27.5625px", "27.625px", "28px", "28.5px"]) {
              if (!(await measureLive(step))) {
                hiddenMicroTop = step;
                break;
              }
            }
          }
        } finally {
          await liveBrowser.close();
        }
        const microAt27515625 = await verifyExit(live27515625 ? "timely" : "no-motion", makeMicroRotDoc("27.515625px", !live27515625));
        if (!live27515625) {
          expect(microAt27515625.map(v => v.code)).toEqual(["ESCAPE_NOT_CLOSED"]);
        } else {
          expect(microAt27515625.filter(v => v.code === "ESCAPE_NOT_CLOSED")).toEqual([]);
          expect(microAt27515625.filter(v => v.code === "REDUCED_MOTION_IGNORED").map(v => Number(v.measured.durationMs)).sort((a, b) => a - b)).toEqual([180, 500]);
          const microHiddenAtStep = await verifyExit("no-motion", makeMicroRotDoc(hiddenMicroTop, true));
          expect(microHiddenAtStep.map(v => v.code)).toEqual(["ESCAPE_NOT_CLOSED"]);
        }
      }

      // Cancelling rotations (outer rotate(45deg) > inner overflow:hidden; rotate(-45deg)) must stay a real overflow box, not a screen-space polygon.
      const cancelRotHidden = await verifyExit("no-motion", html(`
        <button id="trigger" aria-haspopup="dialog" aria-controls="panel" aria-expanded="false">Details</button>
        <div id="panel" role="dialog" aria-label="Details" aria-modal="true" style="position:fixed;inset:120px auto auto 32px;padding:20px;background:white">
          <button id="inside">Continue</button>
          <div style="position:relative;margin:48px;width:32px;height:64px;overflow:visible;transform:rotate(45deg)">
            <div style="position:relative;width:32px;height:64px;overflow:hidden;transform:rotate(-45deg)">
              <div id="mover" style="position:absolute;left:0;top:27.5px;width:32px;height:32px;box-shadow:0 36px 0 0 red"></div>
            </div>
          </div>
        </div>`,
        "@keyframes init-fade { from { opacity: 1; } to { opacity: 0.4; } } #mover.init-anim { animation: init-fade 500ms linear infinite; }", `
        const trigger = document.querySelector('#trigger');
        const panel = document.querySelector('#panel');
        const mover = document.querySelector('#mover');
        mover.classList.add('init-anim');
        trigger.onclick = () => { trigger.setAttribute('aria-expanded', 'true'); mover.classList.remove('init-anim'); panel.firstElementChild.focus(); };
        function close() { panel.remove(); window.recordClose?.(); trigger.setAttribute('aria-expanded', 'false'); trigger.focus(); }
        addEventListener('keydown', (e) => { if (e.key === 'Escape' && panel.isConnected) { mover.animate([{ opacity: 1 }, { opacity: 0.2 }], 310); setTimeout(() => close(), 215); } });
      `));
      expect(cancelRotHidden.map(v => v.code)).toEqual(["ESCAPE_NOT_CLOSED"]);

      // Individual translate with calc() tokens (e.g. calc(25% - 7.5px) calc(50% - 15.5px)) must tokenize without splitting inside parens.
      const calcTranslateVis = await verifyExit("timely", html(`
        <button id="trigger" aria-haspopup="dialog" aria-controls="panel" aria-expanded="false">Details</button>
        <div id="panel" role="dialog" aria-label="Details" aria-modal="true" style="position:fixed;inset:120px auto auto 32px;padding:20px;background:white">
          <button id="inside">Continue</button>
          <div id="clip-wrap" style="position:relative;margin:48px;width:32px;height:64px;overflow:hidden;transform:rotate(45deg)">
            <div id="mover" style="position:absolute;left:0;top:27.484375px;width:32px;height:32px;translate:calc(25% - 7.5px) calc(50% - 15.5px);rotate:.02deg;box-shadow:0 36px 0 0 red"></div>
          </div>
        </div>`,
        "@keyframes init-fade { from { opacity: 1; } to { opacity: 0.4; } } #mover.init-anim { animation: init-fade 500ms linear infinite; }", `
        const trigger = document.querySelector('#trigger');
        const panel = document.querySelector('#panel');
        const mover = document.querySelector('#mover');
        mover.classList.add('init-anim');
        trigger.onclick = () => { trigger.setAttribute('aria-expanded', 'true'); mover.classList.remove('init-anim'); panel.firstElementChild.focus(); };
        function close() { panel.remove(); window.recordClose?.(); trigger.setAttribute('aria-expanded', 'false'); trigger.focus(); }
        addEventListener('keydown', (e) => { if (e.key === 'Escape' && panel.isConnected) { ${closeAtAnimationEnd("mover.animate([{ opacity: 1 }, { opacity: 0.2 }], 180)")} } });
      `));
      expect(calcTranslateVis.filter(v => v.code === "ESCAPE_NOT_CLOSED")).toEqual([]);
      expect(calcTranslateVis.filter(v => v.code === "REDUCED_MOTION_IGNORED").map(v => Number(v.measured.durationMs)).sort((a, b) => a - b)).toEqual([180, 500]);

      // transform-box: content-box (and fill-box) resolves % in translate/transform against the content box (29x29), matching the equivalent .5px .5px control.
      const tboxTop = isMacWebKit ? "28px" : "27.484375px";
      for (const moverStyle of [
        `box-sizing:border-box;position:absolute;left:0;top:${tboxTop};width:32px;height:32px;padding:1.5px;transform-box:content-box;translate:calc(25% - 6.75px) calc(50% - 14px);rotate:.02deg;box-shadow:0 36px 0 0 red`,
        `box-sizing:border-box;position:absolute;left:0;top:${tboxTop};width:32px;height:32px;padding:1.5px;transform-box:content-box;translate:.5px .5px;rotate:.02deg;box-shadow:0 36px 0 0 red`,
        `box-sizing:border-box;position:absolute;left:0;top:${tboxTop};width:32px;height:32px;padding:1.5px;transform-box:content-box;transform:translate(calc(25% - 6.75px), calc(50% - 14px)) rotate(.02deg);box-shadow:0 36px 0 0 red`,
      ]) {
        const tboxRes = await verifyExit("timely", html(`
          <button id="trigger" aria-haspopup="dialog" aria-controls="panel" aria-expanded="false">Details</button>
          <div id="panel" role="dialog" aria-label="Details" aria-modal="true" style="position:fixed;inset:120px auto auto 32px;padding:20px;background:white">
            <button id="inside">Continue</button>
            <div id="clip-wrap" style="position:relative;margin:48px;width:32px;height:64px;overflow:hidden;transform:rotate(45deg)">
              <div id="mover" style="${moverStyle}"></div>
            </div>
          </div>`,
          "@keyframes init-fade { from { opacity: 1; } to { opacity: 0.4; } } #mover.init-anim { animation: init-fade 500ms linear infinite; }", `
          const trigger = document.querySelector('#trigger');
          const panel = document.querySelector('#panel');
          const mover = document.querySelector('#mover');
          mover.classList.add('init-anim');
          trigger.onclick = () => { trigger.setAttribute('aria-expanded', 'true'); mover.classList.remove('init-anim'); panel.firstElementChild.focus(); };
          function close() { panel.remove(); window.recordClose?.(); trigger.setAttribute('aria-expanded', 'false'); trigger.focus(); }
          addEventListener('keydown', (e) => { if (e.key === 'Escape' && panel.isConnected) { ${closeAtAnimationEnd("mover.animate([{ opacity: 1 }, { opacity: 0.2 }], 180)")} } });
        `));
        expect(tboxRes.filter(v => v.code === "ESCAPE_NOT_CLOSED")).toEqual([]);
        expect(tboxRes.filter(v => v.code === "REDUCED_MOTION_IGNORED").map(v => Number(v.measured.durationMs)).sort((a, b) => a - b)).toEqual([180, 500]);
      }
    }, 150_000);

    test("does not report reduced motion for a negative-endDelay animation whose visible active slice is stationary", async () => {
      const findings = await verify(html(
        '<div id="still" class="tile"></div>',
        "@keyframes late-fade { 0%, 60% { opacity: 1; } 100% { opacity: 0; } } #still { animation: late-fade 300ms linear; }",
        "const a = document.getElementById('still').getAnimations()[0]; if (a?.effect) a.effect.updateTiming({ endDelay: -150 });",
      ));
      expect(findings).toEqual([]);
    });

    test("reports running ::backdrop animations under prefers-reduced-motion: reduce (including WebKit empty pseudoElement)", async () => {
      const findings = await verify(html(
        '<dialog id="bd-dlg">Backdrop motion</dialog>',
        "@keyframes bd-pulse { from { opacity: 1; } to { opacity: 0.4; } } #bd-dlg::backdrop { background: rgba(0, 0, 0, 0.5); animation: bd-pulse 400ms infinite alternate; }",
        "document.getElementById('bd-dlg').showModal();",
      ));
      const reduced = findings.filter(v => v.code === "REDUCED_MOTION_IGNORED");
      expect(reduced.length).toBeGreaterThanOrEqual(1);
    });

    test("accepts a 280ms Escape close during a longer visible exit", async () => {
      const findings = await verifyExit("timely", dialog(`
        panel.animate([{ opacity: 1 }, { opacity: .5 }], 800);
        setTimeout(() => close(), 280);
      `));
      expect(findings.map(v => v.code)).toEqual(["REDUCED_MOTION_IGNORED"]);
      expect(findings[0]?.measured.durationMs).toBe(800);
    }, 20_000);

    test("enforces the 350ms wall-clock budget from Escape press even after initial frame waits", async () => {
      const findings = await verifyExit("late", dialog("panel.animate([{opacity:1},{opacity:.5}], 385).finished.then(() => close());"));
      expect(findings.map(v => v.code).sort()).toEqual(["ESCAPE_NOT_CLOSED", "REDUCED_MOTION_IGNORED"]);

      // Even on a heavy 3840x2160 viewport with a borderline shadow on Escape, the closure deadline stays at 350ms.
      await withIsolatedEngine(async freshEngine => {
        const shadow = browser === "webkit" ? "0 0 2px -2px red" : "0 0 1px -1px red";
        const heavyDoc = dialog(
          "panel.querySelector('.heavy-sh').animate([{ opacity: 1 }, { opacity: 0.2 }], 300); setTimeout(() => close(), 370);",
          `<div class="heavy-sh" style="width:32px;height:32px;box-shadow:${shadow}"></div>`,
          "body { background-image: repeating-linear-gradient(45deg, #f4f4f5 0 2px, #e4e4e7 2px 4px); }",
        );
        const report = await timedEscape(freshEngine, "late", heavyDoc, async doc => {
          const report = await verifyFixture(doc, ["3840x2160"], 12_000, freshEngine);
          await freshEngine.close();
          return report;
        });
        const codes = report.violations
          .filter(v => v.code === "REDUCED_MOTION_IGNORED" || v.code === "ESCAPE_NOT_CLOSED")
          .map(v => v.code);
        expect(codes).toEqual(["ESCAPE_NOT_CLOSED"]);
      });
    }, 20_000);

    test("still reports a panel that remains open beyond the finite-exit wait cap", async () => {
      const findings = await verifyExit("late", dialog("panel.animate([{opacity:1},{opacity:.5}], 2000).finished.then(() => close());"));
      expect(findings.map(v => v.code).sort()).toEqual(["ESCAPE_NOT_CLOSED", "REDUCED_MOTION_IGNORED"]);
    });

    function cssTooltipExit() {
      return html(`
        <button id="trigger" aria-describedby="tip">Tooltip</button>
        <span id="tip" role="tooltip" hidden>Tooltip text</span>`, `
        #tip { position: absolute; top: 145px; left: 24px; padding: 8px; background: #18181b; color: white; }
        #tip[data-closing] { animation: exit 150ms; }`, `
        const trigger = document.querySelector('#trigger');
        const tip = document.querySelector('#tip');
        trigger.onmouseenter = trigger.onfocus = () => { tip.hidden = false; };
        trigger.onmouseleave = trigger.onblur = () => { tip.hidden = true; };
        addEventListener('keydown', (e) => {
          if (e.key !== 'Escape' || tip.hidden) return;
          tip.addEventListener('animationend', () => { tip.hidden = true; window.recordClose?.(); tip.removeAttribute('data-closing'); }, {once:true});
          tip.setAttribute('data-closing', '');
          ${finishRunningExits("tip", 150)}
        });
      `);
    }

    test("lets a CSS tooltip exit finish with the pointer still on the trigger", async () => {
      const findings = await verifyExit("timely", cssTooltipExit());
      expect(findings.map(v => v.code)).toEqual(["REDUCED_MOTION_IGNORED"]);
      expect(findings[0]?.measured.durationMs).toBe(150);
    }, 20_000);

    test("serializes shared per-DPR isolated shadow probes across parallel viewports", async () => {
      // Pre-warm the shared DPR=1 shadow probe, then verify two parallel same-DPR viewports whose borderline shadows disagree.
      const visTop = isMacWebKit ? "28.484375px" : "27.484375px";
      const hidTop = isMacWebKit ? "29px" : "28.5px";
      for (let i = 0; i < 8; i++) {
        // Unique color per iteration prevents shadowProbeCache hits so every iteration executes concurrent evaluate+screenshot calls.
        const doc = html(`
          <div style="position:fixed;inset:120px auto auto 32px;padding:20px;background:white">
            <div style="position:relative;margin:48px;width:32px;height:64px;overflow:hidden;transform:rotate(45deg)">
              <div id="mover"></div>
            </div>
          </div>`,
          `@keyframes init-fade { from { opacity: 1; } to { opacity: 0.4; } }
           #mover { position:absolute; left:0; top:${visTop}; width:32px; height:32px; transform:rotate(.02deg); box-shadow:0 36px 0 0 rgb(255, 0, ${i}); animation:init-fade 500ms linear infinite; }
           @media (max-width: 1260px) { #mover { top:${hidTop}; } }`,
        );
        const rep = await verifyFixture(doc, ["1280x800", "1240x800"], 12_000);
        expect(rep.partial, JSON.stringify(rep.partialReasons)).toBe(false);
        const v1280 = rep.violations.filter(v => v.viewport === "1280x800" && v.code === "REDUCED_MOTION_IGNORED");
        const v1240 = rep.violations.filter(v => v.viewport === "1240x800" && v.code === "REDUCED_MOTION_IGNORED");
        expect(v1280.length).toBe(1);
        expect(v1240.length).toBe(0);
      }
    }, 25_000);

    test("ignores motion completely clipped by a non-zero overflow:clip ancestor while keeping visible controls, and closes failed shadow probe contexts", async () => {
      // 1. Child at top:150px inside a 100px overflow:clip ancestor paints 0px -> must not report REDUCED_MOTION_IGNORED.
      for (const [bodyHtml, extraCss] of [
        [`<div style="position:relative;width:200px;height:100px;overflow:clip"><div style="position:absolute;top:150px;left:10px;width:40px;height:40px;background:red;animation:clip-fade 500ms linear infinite"></div></div>`, ""],
        [`<div style="position:relative;width:200px;height:100px;overflow:clip"><div id="p1" style="position:absolute;top:150px;left:10px;animation:clip-fade 500ms linear infinite"></div></div>`, `#p1::before { content: "x"; }`],
        [`<div style="position:relative;width:200px;height:100px;overflow:hidden"><div id="p2" style="position:absolute;top:150px;left:10px"></div></div>`, `#p2::before { content: "x"; animation: clip-fade 500ms linear infinite; }`],
        [`<div style="position:relative;width:200px;height:100px;overflow:clip"><div style="position:absolute;top:150px;left:10px;color:red;text-shadow:0 80px 0 red;animation:clip-fade 500ms linear infinite">Hi</div></div>`, ""],
        [`<div style="position:relative;width:200px;height:100px;overflow:clip"><div style="position:absolute;top:150px;left:10px;color:red;text-shadow:0 -220px 0 red;animation:clip-fade 500ms linear infinite">Hi</div></div>`, ""],
        [`<div style="position:relative;width:200px;height:100px;overflow:clip"><div style="position:absolute;top:150px;left:10px;width:40px;height:40px;background:red;filter:drop-shadow(0 8px 0 red);animation:clip-fade 500ms linear infinite"></div></div>`, ""],
        [`<div style="position:relative;width:200px;height:100px;overflow:clip"><div style="position:absolute;top:150px;left:10px;width:40px;height:40px;background:red;filter:drop-shadow(0 -220px 0 red);animation:clip-fade 500ms linear infinite"></div></div>`, ""],
        [`<div style="position:relative;width:100px;height:100px;border-radius:50%;overflow:clip"><div style="position:absolute;top:0;left:0;width:8px;height:8px;background:red;animation:clip-fade 500ms linear infinite"></div></div>`, ""],
        [`<div style="position:relative;width:100px;height:100px;border-top-left-radius:100%;overflow:clip"><div style="position:absolute;top:19px;left:19px;width:8px;height:8px;background:red;animation:clip-fade 500ms linear infinite"></div></div>`, ""],
        [`<div style="position:relative;width:200px;height:100px;overflow:clip"><div id="p3" style="position:absolute;top:0;left:10px;height:20px"></div></div>`, `#p3::before { content: "x"; position: relative; top: 120px; animation: clip-fade 500ms linear infinite; }`],
        [`<div style="position:relative;width:200px;height:100px;overflow:clip"><div style="position:absolute;top:20px;left:10px;color:transparent;text-shadow:0 200px 0 red;animation:clip-fade 500ms linear infinite">Hi</div></div>`, ""],
        [`<div style="position:relative;width:200px;height:100px;overflow:clip"><div id="p4" style="margin-top:0"></div></div>`, `#p4::before { content: "x"; position: absolute; top: 150px; left: 10px; color: red; animation: clip-fade 500ms linear infinite; }`],
        [`<div style="position:relative;width:100px;height:100px;overflow:clip"><div id="p6" style="width:200px"></div></div>`, `#p6::before { content: ""; display: block; width: 10px; height: 10px; background: red; position: relative; left: -20px; animation: clip-fade 500ms linear infinite; }`],
        [`<div style="position:relative;width:100px;height:100px;overflow:clip"><div id="p7" style="position:absolute;left:50px;top:10px;direction:rtl"></div></div>`, `#p7::before { content: ""; display: block; width: 10px; height: 10px; background: red; position: relative; left: 0px; right: 120px; animation: clip-fade 500ms linear infinite; }`],
        [`<div style="position:relative;width:10px;height:10px;left:15px;top:15px;overflow:clip"><div style="position:absolute;left:-15px;top:-15px;width:10px;height:10px;background:red;filter:drop-shadow(30px 0 0 red) drop-shadow(60px 0 0 red) drop-shadow(120px 0 0 red) drop-shadow(240px 0 0 red) drop-shadow(480px 0 0 red) drop-shadow(0 30px 0 red) drop-shadow(0 60px 0 red) drop-shadow(0 120px 0 red) drop-shadow(0 240px 0 red);animation:clip-fade 500ms linear infinite"></div></div>`, ""],
        [`<div style="width:80px;height:80px;transform:translate(150px,150px);overflow:clip"><div id="p9"></div></div>`, `#p9::before { content: ""; display: block; width: 10px; height: 10px; background: red; position: fixed; top: 120px; left: 10px; animation: clip-fade 500ms linear infinite; }`],
        [`<div style="position:relative;left:100px;width:20px;height:30px;overflow:clip"><div id="p13" style="position:relative;left:-100px;width:120px;text-align:right;font-size:0"><span style="display:inline-block;width:50px;height:10px"></span></div></div>`, `#p13::before { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
        [`<div style="position:relative;left:100px;width:20px;height:10px;overflow:clip"><div id="p16" style="position:relative;left:-100px;width:120px;text-align:right;font-size:0"><span style="display:inline-block;width:115px;height:10px"></span></div></div>`, `#p16::after { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
        [`<div style="position:relative;width:120px;height:5px;overflow:clip"><div id="p17" style="width:120px;text-align:right;font-size:0"><span style="display:inline-block;width:50px;height:10px"></span></div></div>`, `#p17::before { content: ""; display: inline-block; width: 10px; height: 4px; background: red; animation: clip-fade 500ms linear infinite; }`],
        [`<div style="position:relative;width:110px;height:32px;overflow:clip"><div id="p21" style="width:120px;font:16px/32px sans-serif;text-align:left"><span style="display:inline-block;width:115px;height:10px"></span></div></div>`, `#p21::after { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
        [`<div style="position:relative;width:120px;height:8px;overflow:clip"><div id="p22" style="width:120px;font:16px/24px sans-serif"><span style="display:inline-block;width:50px;height:24px;overflow:hidden">Label</span></div></div>`, `#p22::before { content: ""; display: inline-block; width: 10px; height: 12px; background: red; animation: clip-fade 500ms linear infinite; }`],
        [`<div style="position:relative;width:120px;height:6px;overflow:clip"><div id="p23" style="width:120px;font:16px/24px sans-serif"><span style="display:inline-block;width:50px;height:4px"></span></div></div>`, `#p23::before { content: ""; display: inline-block; width: 10px; height: 10px; vertical-align: middle; background: red; animation: clip-fade 500ms linear infinite; }`],
      ] as const) {
        const clippedOut = await verify(html(bodyHtml, `@keyframes clip-fade { from { opacity: 1; } to { opacity: 0.3; } } ${extraCss}`));
        expect(clippedOut).toEqual([]);
      }

      // Controls that DO paint inside the clip (overlap, box-shadow/outline/text-shadow/drop-shadow reaching back, slide-in, and inside rounded circle).
      for (const [wrapHtml, extraCss] of [
        [`<div style="position:relative;width:200px;height:100px;overflow:clip"><div style="position:absolute;top:80px;left:10px;width:40px;height:40px;background:red;animation:clip-fade 500ms linear infinite"></div></div>`, ""],
        [`<div style="position:relative;width:200px;height:100px;overflow:clip"><div style="position:absolute;top:150px;left:10px;width:40px;height:40px;box-shadow:0 -80px 0 0 red;animation:clip-fade 500ms linear infinite"></div></div>`, ""],
        [`<div style="position:relative;width:200px;height:100px;overflow:clip"><div style="position:absolute;top:150px;left:10px;width:40px;height:40px;outline:60px solid red;animation:clip-fade 500ms linear infinite"></div></div>`, ""],
        [`<div style="position:relative;width:200px;height:100px;overflow:clip"><div style="position:absolute;top:150px;left:10px;color:red;text-shadow:0 -80px 0 red;animation:clip-fade 500ms linear infinite">Hi</div></div>`, ""],
        [`<div style="position:relative;width:200px;height:100px;overflow:clip"><div style="position:absolute;top:20px;left:10px;color:transparent;text-shadow:0 20px 0 red;animation:clip-fade 500ms linear infinite">Hi</div></div>`, ""],
        [`<div style="position:relative;width:200px;height:100px;overflow:clip"><div style="position:absolute;top:150px;left:10px;width:40px;height:40px;background:red;filter:drop-shadow(0 -80px 0 red);animation:clip-fade 500ms linear infinite"></div></div>`, ""],
        [`<div style="position:relative;width:200px;height:100px;overflow:clip"><div style="position:absolute;top:150px;left:10px;width:40px;height:40px;background:red;filter:drop-shadow(0 0 0 red) drop-shadow(0 0 0 red) drop-shadow(0 0 0 red) drop-shadow(0 0 0 red) drop-shadow(0 0 0 red) drop-shadow(0 -80px 0 red);animation:clip-fade 500ms linear infinite"></div></div>`, ""],
        [`<div style="position:relative;width:10px;height:10px;left:25px;top:25px;overflow:clip"><div style="position:absolute;left:-25px;top:-25px;width:10px;height:10px;background:red;filter:drop-shadow(30px 0 0 red) drop-shadow(60px 0 0 red) drop-shadow(120px 0 0 red) drop-shadow(240px 0 0 red) drop-shadow(480px 0 0 red) drop-shadow(0 30px 0 red) drop-shadow(0 60px 0 red) drop-shadow(0 120px 0 red) drop-shadow(0 240px 0 red);animation:clip-fade 500ms linear infinite"></div></div>`, ""],
        [`<div style="position:relative;width:200px;height:100px;overflow:clip"><div style="position:absolute;top:150px;left:10px;width:40px;height:40px;background:red;animation:clip-slide 500ms linear infinite"></div></div>`, ""],
        [`<div style="position:relative;width:100px;height:100px;border-radius:50%;overflow:clip"><div style="position:absolute;top:12px;left:12px;width:16px;height:16px;background:red;animation:clip-fade 500ms linear infinite"></div></div>`, ""],
        [`<div style="position:relative;width:100px;height:100px;border-top-left-radius:100%;overflow:clip"><div style="position:absolute;top:25px;left:25px;width:8px;height:8px;background:red;animation:clip-fade 500ms linear infinite"></div></div>`, ""],
        [`<div style="position:relative;width:100px;height:100px;overflow:clip;display:flow-root"><div style="display:contents;position:relative"><div id="p5" style="margin-top:80px"></div></div></div>`, `#p5::before { content: "x"; position: absolute; top: 50px; left: 10px; color: red; animation: clip-fade 500ms linear infinite; }`],
        [`<div style="position:relative;width:100px;height:100px;overflow:clip"><div id="p8" style="position:absolute;left:50px;top:10px;direction:rtl"></div></div>`, `#p8::before { content: ""; display: block; width: 10px; height: 10px; background: red; position: relative; left: 100px; right: 20px; animation: clip-fade 500ms linear infinite; }`],
        [`<div style="position:relative;width:40px;height:40px;overflow:clip"><div id="p10" style="width:120px;height:30px;direction:rtl;text-align:left"></div></div>`, `#p10::before { content: ""; display: inline-block; width: 10px; height: 10px; background: red; position: relative; left: 10px; animation: clip-fade 500ms linear infinite; }`],
        [`<div style="position:relative;width:40px;height:40px;left:80px;overflow:clip"><div id="p11" style="position:absolute;left:-80px;top:0;width:100px;height:40px;writing-mode:vertical-rl"></div></div>`, `#p11::before { content: ""; display: block; width: 10px; height: 10px; background: red; position: relative; left: -5px; animation: clip-fade 500ms linear infinite; }`],
        [`<div style="width:80px;height:80px;transform:translate(150px,150px);overflow:clip"><div id="p12"></div></div>`, `#p12::before { content: ""; display: block; width: 10px; height: 10px; background: red; position: fixed; top: 10px; left: 10px; animation: clip-fade 500ms linear infinite; }`],
        [`<div style="position:relative;width:20px;height:30px;overflow:clip"><div id="p14" style="width:120px;text-align:right;font-size:0"><span style="display:inline-block;width:110px;height:10px"></span></div></div>`, `#p14::before { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
        [`<div style="position:relative;left:100px;width:20px;height:30px;overflow:clip"><div id="p15" style="position:relative;left:-100px;width:120px;text-align:right;font-size:0"><span style="display:inline-block;width:115px;height:10px"></span></div></div>`, `#p15::before { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
        [`<div style="position:relative;left:100px;width:20px;height:30px;overflow:clip"><div id="p18" style="position:relative;left:-100px;width:120px;text-align:right;font-size:0"><span style="display:inline-block;width:115px;height:10px"></span></div></div>`, `#p18::after { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
        [`<div style="position:relative;width:20px;height:30px;overflow:clip"><div id="p19" style="width:120px;text-align:left;font-size:0"><span style="display:inline-block;width:115px;height:10px"></span></div></div>`, `#p19::after { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
        [`<div style="position:relative;width:120px;height:5px;overflow:clip"><div id="p20" style="width:120px;text-align:right;font-size:0"><span style="display:inline-block;width:50px;height:4px"></span></div></div>`, `#p20::before { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
        [`<div style="position:relative;width:110px;height:64px;overflow:clip"><div id="p24" style="width:120px;font:16px/32px sans-serif;text-align:left"><span style="display:inline-block;width:115px;height:10px"></span></div></div>`, `#p24::after { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
        [`<div style="position:relative;width:120px;height:8px;overflow:clip"><div id="p25" style="width:120px;font:16px/24px sans-serif"><span style="display:inline-block;width:50px;height:24px">Label</span></div></div>`, `#p25::before { content: ""; display: inline-block; width: 10px; height: 12px; background: red; animation: clip-fade 500ms linear infinite; }`],
        [`<div style="position:relative;width:120px;height:10px;overflow:clip"><div id="p26" style="width:120px;font:16px/24px sans-serif"><span style="display:inline-block;width:50px;height:4px"></span></div></div>`, `#p26::before { content: ""; display: inline-block; width: 10px; height: 10px; vertical-align: middle; background: red; animation: clip-fade 500ms linear infinite; }`],
      ] as const) {
        const vis = await verify(html(
          wrapHtml,
          `@keyframes clip-fade { from { opacity: 1; } to { opacity: 0.3; } } @keyframes clip-slide { from { transform: translateY(0px); } to { transform: translateY(-100px); } } ${extraCss}`,
        ));
        expect(vis.map(v => v.code)).toEqual(["REDUCED_MOTION_IGNORED"]);
      }

      // 2. If shadow probe initialization fails after newContext(), the failed context must be closed before retry.
      await withIsolatedEngine(async probeEngine => {
        const b = await probeEngine.ensureBrowser() as Browser;
        const baseCount = b.contexts().length;
        const origNewContext = b.newContext.bind(b);
        let failOnce = true;
        (b as unknown as { newContext: typeof b.newContext }).newContext = async (...args) => {
          const ctx = await origNewContext(...args);
          if (failOnce) {
            failOnce = false;
            const origNewPage = ctx.newPage.bind(ctx);
            (ctx as unknown as { newPage: typeof ctx.newPage }).newPage = async () => {
              const pg = await origNewPage();
              await pg.close();
              return pg;
            };
          }
          return ctx;
        };
        const spec = {
          id: 1, dpr: 1, width: 32, height: 32, elLeft: 0, elTop: 0, boxShadow: "0 0 1px -1px red",
          borderTopLeftRadius: "0px", borderTopRightRadius: "0px", borderBottomRightRadius: "0px", borderBottomLeftRadius: "0px",
          borderTopWidth: "0px", borderRightWidth: "0px", borderBottomWidth: "0px", borderLeftWidth: "0px",
          opacity: 0.9, composited: true, matrix: [1, 0, 0, 1] as [number, number, number, number],
          own: { mat: [1, 0, 0, 1] as [number, number, number, number], e: 0, f: 0, ox: 16, oy: 16 },
          clips: [],
        };
        const measure = (probeEngine as unknown as { measureIsolatedShadowPainted: (br: Browser, s: typeof spec) => Promise<boolean | null> }).measureIsolatedShadowPainted.bind(probeEngine);
        await measure(b, spec);
        expect(b.contexts().length).toBe(baseCount);
        await measure(b, spec);
        expect(b.contexts().length).toBe(baseCount + 1);
        (b as unknown as { newContext: typeof b.newContext }).newContext = origNewContext;
      });
    }, 45_000);

    test("computes CSS line-box heights accurately for wrapped and standalone inline pseudos", async () => {
      const browserType = browser === "chromium" ? chromium : webkit;
      const execPath = resolveBrowserExecutable(browser, browserType.executablePath());
      const liveBrowser = await browserType.launch({
        headless: true,
        executablePath: execPath,
        ...(browser === "chromium"
          ? { ...chromiumSandboxOptions(process.getuid?.(), process.env.CI), args: ["--disable-gpu", "--disable-dev-shm-usage"] }
          : {}),
      });
      const liveCtx = await liveBrowser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
      const livePg = await liveCtx.newPage();
      const measureLive = async (doc: string) => {
        await livePg.setContent(doc, { waitUntil: "load" });
        await livePg.evaluate(() => {
          for (const a of document.getAnimations()) {
            a.pause();
            a.currentTime = 0;
          }
        });
        const shot0 = await livePg.screenshot({ clip: { x: 0, y: 0, width: 320, height: 280 } });
        await livePg.evaluate(() => {
          for (const a of document.getAnimations()) a.currentTime = 250;
        });
        const shot250 = await livePg.screenshot({ clip: { x: 0, y: 0, width: 320, height: 280 } });
        return Buffer.compare(shot0, shot250) !== 0;
      };
      const fontDependentClipped = new Set(["l3", "l10", "l14", "l19", "l20", "l23", "l26", "l27"]);
      const fontDependentVisible = new Set(["v3", "v6t", "v11", "v14", "v15", "v18"]);
      const fadeCss = "@keyframes clip-fade { from { opacity: 1; } to { opacity: 0.3; } }";

      try {
        for (const [bodyHtml, extraCss] of [
          // R42: 115x37 inline-block with Label (line 1 ends at 37px, wrapped 10x10 ::after at y=48..58).
          [`<div style="position:relative;width:110px;height:47px;overflow:clip"><div id="l1" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:115px;height:37px">Label</span></div></div>`, `#l1::after { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
          // Earlier taller sibling on line 1 (50x60 va:baseline pushes line 1 bottom to 71px -> ::after at y=82..92).
          [`<div style="position:relative;width:110px;height:81px;overflow:clip"><div id="l2" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:50px;height:60px"></span><span style="display:inline-block;width:65px;height:10px;vertical-align:top"></span></div></div>`, `#l2::after { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
          // Non-replaced inline span with line-height: 60px (line 1 bottom 60px -> ::after at y=71..81).
          [`<div style="position:relative;width:110px;height:70px;overflow:clip"><div id="l3" style="width:120px;font:16px/32px sans-serif"><span style="line-height:60px">HelloWorldWide</span></div></div>`, `#l3::after { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
          // Guaranteed-wrap non-replaced inline span with line-height: 60px (wraps on all OS fonts).
          [`<div style="position:relative;width:110px;height:70px;overflow:clip"><div id="l3w" style="width:120px;font:16px/32px sans-serif"><span style="line-height:60px">HelloWorldWideWrapped</span></div></div>`, `#l3w::after { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
          // Standalone ::after inside empty host (16/32 strut baseline at y=21 -> 10x10 ::after at y=11..21).
          [`<div style="position:relative;width:110px;height:10px;overflow:clip"><div id="l4" style="width:120px;font:16px/32px sans-serif"></div></div>`, `#l4::after { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
          // Block child before ::after (block height 40px -> ::after at y=51..61).
          [`<div style="position:relative;width:110px;height:50px;overflow:clip"><div id="l5" style="width:120px;font:16px/32px sans-serif"><div style="height:40px"></div></div></div>`, `#l5::after { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
          // Text-bearing inline-block ::after with overflow: hidden uses bottom margin edge as baseline (y=48..58) and clips own text.
          [`<div style="position:relative;width:110px;height:47px;overflow:clip"><div id="l6" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:115px;height:37px">Label</span></div></div>`, `#l6::after { content: "X"; display: inline-block; width: 10px; height: 10px; overflow: hidden; background: red; color: red; animation: clip-fade 500ms linear infinite; }`],
          // font-size: 0 wrapped ::after starts directly at y=10..20 (strut height 0, not 16px fallback).
          [`<div style="position:relative;width:110px;height:10px;overflow:clip"><div id="l7" style="width:120px;font-size:0"><span style="display:inline-block;width:115px;height:10px"></span></div></div>`, `#l7::after { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
          // Percentage vertical-align: 50% resolves against line-height (16px on 32px lh -> y=37..47; with 36px clip -> 0px).
          [`<div style="position:relative;width:110px;height:36px;overflow:clip"><div id="l8" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:115px;height:37px">Label</span></div></div>`, `#l8::after { content: ""; display: inline-block; width: 10px; height: 10px; vertical-align: 50%; background: red; animation: clip-fade 500ms linear infinite; }`],
          // R43 F1: text-bearing ::after starts at y=37 (glyph ink at y=46..58) -> 0px inside 37px clip, and 0px with transparent bg inside 40px clip.
          [`<div style="position:relative;width:110px;height:37px;overflow:clip"><div id="l9" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:115px;height:37px">Label</span></div></div>`, `#l9::after { content: "X"; display: inline-block; width: 10px; height: 10px; background: red; color: red; animation: clip-fade 500ms linear infinite; }`],
          [`<div style="position:relative;width:110px;height:40px;overflow:clip"><div id="l10" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:115px;height:37px">Label</span></div></div>`, `#l10::after { content: "X"; display: inline-block; width: 10px; height: 10px; background: transparent; color: red; animation: clip-fade 500ms linear infinite; }`],
          // R43 F2 clipped control: overflow:clip with 0px margin clips upward text-shadow.
          [`<div style="position:relative;width:110px;height:15px;overflow:clip"><div id="l11" style="width:120px;font:16px/32px sans-serif"></div></div>`, `#l11::after { content: "X"; display: inline-block; width: 40px; height: 10px; position: relative; top: 20px; background: transparent; color: transparent; text-shadow: 0 -24px red; overflow: clip; overflow-clip-margin: 0px; animation: clip-fade 500ms linear infinite; }`],
          // R43 F3: same-line earlier 40x60 baseline sibling sets line baseline to y=60 -> ::after (and ::before) sit at y=50..60.
          [`<div style="position:relative;width:110px;height:18px;overflow:clip"><div id="l12" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:40px;height:60px"></span><span style="display:inline-block;width:50px;height:10px;vertical-align:top"></span></div></div>`, `#l12::after { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
          [`<div style="position:relative;width:110px;height:49px;overflow:clip"><div id="l13" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:50px;height:10px;vertical-align:top"></span><span style="display:inline-block;width:40px;height:60px"></span></div></div>`, `#l13::before { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
          // R44 F1/F2/F3: text-transform lowercase, transformed sibling (translateY(-40px) / rotate(45deg)), and height:0 overflow:clip text pseudo.
          [`<div style="position:relative;width:110px;height:48px;overflow:clip"><div id="l14" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:115px;height:37px">Label</span></div></div>`, `#l14::after { content: "X"; text-transform: lowercase; display: inline-block; width: 10px; height: 10px; background: transparent; color: red; animation: clip-fade 500ms linear infinite; }`],
          [`<div style="position:relative;width:110px;height:49px;overflow:clip"><div id="l15" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:40px;height:60px;transform:translateY(-40px)"></span><span style="display:inline-block;width:50px;height:10px"></span></div></div>`, `#l15::after { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
          [`<div style="position:relative;width:110px;height:49px;overflow:clip"><div id="l16" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:40px;height:60px;transform:rotate(45deg)"></span><span style="display:inline-block;width:50px;height:10px;vertical-align:top"></span></div></div>`, `#l16::after { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
          [`<div style="position:relative;width:150px;height:50px;overflow:clip"><div id="l17" style="width:120px"></div></div>`, `#l17::after { content: "Hello"; display: block; width: 120px; height: 0; overflow: clip; color: red; animation: clip-fade 500ms linear infinite; }`],
          [`<div id="l18" style="width:120px"></div>`, `#l18::after { content: "Hello"; display: block; width: 120px; height: 0; overflow: clip; color: red; animation: clip-fade 500ms linear infinite; }`],
          // R45 F1/F2/F3/F4: small-caps, en uppercase i, 0x60 / h0 transformed siblings, and h0 self-clip with small ocm / border-box / single-axis clip.
          [`<div style="position:relative;width:110px;height:45px;overflow:clip"><div id="l19" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:115px;height:37px">Label</span></div></div>`, `#l19::after { content: "x"; font-variant-caps: small-caps; display: inline-block; width: 10px; height: 10px; background: transparent; color: red; animation: clip-fade 500ms linear infinite; }`],
          [`<div style="position:relative;width:110px;height:45px;overflow:clip"><div id="l20" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:115px;height:37px">Label</span></div></div>`, `#l20::after { content: "i"; text-transform: uppercase; display: inline-block; width: 40px; height: 10px; background: transparent; color: red; animation: clip-fade 500ms linear infinite; }`],
          [`<div style="position:relative;width:110px;height:49px;overflow:clip"><div id="l21" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:0;height:60px;transform:translateY(-40px)"></span><span style="display:inline-block;width:50px;height:10px;vertical-align:top"></span></div></div>`, `#l21::after { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
          [`<div style="position:relative;width:110px;height:10px;overflow:clip"><div id="l22" style="width:120px;font:16px/32px sans-serif"><div style="height:0;transform:translateY(100px)"></div></div></div>`, `#l22::after { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
          [`<div id="l23" style="width:120px"></div>`, `#l23::after { content: "Hello"; display: block; width: 120px; height: 0; overflow: clip; overflow-clip-margin: 1px; color: red; animation: clip-fade 500ms linear infinite; }`],
          [`<div id="l24" style="width:120px"></div>`, `#l24::after { content: "Hello"; display: block; width: 120px; height: 0; border-top: 12px solid transparent; overflow: clip; overflow-clip-margin: border-box; color: red; animation: clip-fade 500ms linear infinite; }`],
          [`<div style="position:relative;width:150px;height:50px;overflow:clip"><div id="l25" style="width:120px"></div></div>`, `#l25::after { content: "Hello"; display: block; width: 120px; height: 0; overflow: visible clip; overflow-clip-margin: 20px; color: red; animation: clip-fade 500ms linear infinite; }`],
          // R46: lang="" stops lang="tr" inheritance; capitalize uses locale-independent titlecase ("I", not "İ").
          [`<div lang="tr" style="position:relative;width:110px;height:45px;overflow:clip"><div id="l26" lang="" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:115px;height:37px">Label</span></div></div>`, `#l26::after { content: "i"; text-transform: uppercase; display: inline-block; width: 40px; height: 10px; background: transparent; color: red; animation: clip-fade 500ms linear infinite; }`],
          [`<div lang="tr" style="position:relative;width:110px;height:45px;overflow:clip"><div id="l27" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:115px;height:37px">Label</span></div></div>`, `#l27::after { content: "i"; text-transform: capitalize; display: inline-block; width: 40px; height: 10px; background: transparent; color: red; animation: clip-fade 500ms linear infinite; }`],
        ] as const) {
          const id = bodyHtml.match(/id="([^"]+)"/)?.[1] ?? "clipped";
          const doc = html(bodyHtml, `${fadeCss} ${extraCss}`);
          const livePainted = await measureLive(doc);
          const clippedOut = await verify(doc);
          if (fontDependentClipped.has(id)) {
            expect(clippedOut.map(v => v.code), `${id} (live=${livePainted})`).toEqual(livePainted ? ["REDUCED_MOTION_IGNORED"] : []);
          } else {
            expect(livePainted, `${id}-live`).toBe(false);
            expect(clippedOut.map(v => v.code), `${id} (live=${livePainted})`).toEqual([]);
          }
        }

        for (const [bodyHtml, extraCss] of [
          // R42 exact regression: 110x60 clip contains wrapped 10x10 ::after at y=48..58 (100px painted).
          [`<div style="position:relative;width:110px;height:60px;overflow:clip"><div id="v1" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:115px;height:37px">Label</span></div></div>`, `#v1::after { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
          // Earlier taller sibling on line 1 (::after visible at clip height 85px).
          [`<div style="position:relative;width:110px;height:85px;overflow:clip"><div id="v2" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:50px;height:60px"></span><span style="display:inline-block;width:65px;height:10px;vertical-align:top"></span></div></div>`, `#v2::after { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
          // Non-replaced inline span with line-height: 60px (::after visible at clip height 74px).
          [`<div style="position:relative;width:110px;height:74px;overflow:clip"><div id="v3" style="width:120px;font:16px/32px sans-serif"><span style="line-height:60px">HelloWorldWide</span></div></div>`, `#v3::after { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
          [`<div style="position:relative;width:110px;height:74px;overflow:clip"><div id="v3w" style="width:120px;font:16px/32px sans-serif"><span style="line-height:60px">HelloWorldWideWrapped</span></div></div>`, `#v3w::after { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
          // Standalone ::after visible at clip height 14px.
          [`<div style="position:relative;width:110px;height:14px;overflow:clip"><div id="v4" style="width:120px;font:16px/32px sans-serif"></div></div>`, `#v4::after { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
          // Block child before ::after visible at clip height 54px.
          [`<div style="position:relative;width:110px;height:54px;overflow:clip"><div id="v5" style="width:120px;font:16px/32px sans-serif"><div style="height:40px"></div></div></div>`, `#v5::after { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
          // Text-bearing inline-block ::after with overflow: visible uses internal text baseline (y=37..47 -> visible in 40px clip; text ink at y=46..58 visible in 48px clip).
          [`<div style="position:relative;width:110px;height:40px;overflow:clip"><div id="v6" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:115px;height:37px">Label</span></div></div>`, `#v6::after { content: "X"; display: inline-block; width: 10px; height: 10px; background: red; color: red; animation: clip-fade 500ms linear infinite; }`],
          [`<div style="position:relative;width:110px;height:48px;overflow:clip"><div id="v6t" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:115px;height:37px">Label</span></div></div>`, `#v6t::after { content: "X"; display: inline-block; width: 10px; height: 10px; background: transparent; color: red; animation: clip-fade 500ms linear infinite; }`],
          // font-size: 0 wrapped ::after visible at clip height 14px (y=10..20).
          [`<div style="position:relative;width:110px;height:14px;overflow:clip"><div id="v7" style="width:120px;font-size:0"><span style="display:inline-block;width:115px;height:10px"></span></div></div>`, `#v7::after { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
          // Percentage vertical-align: 50% on 32px lh raises ::after to y=37..47 (visible in 40px clip).
          [`<div style="position:relative;width:110px;height:40px;overflow:clip"><div id="v8" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:115px;height:37px">Label</span></div></div>`, `#v8::after { content: ""; display: inline-block; width: 10px; height: 10px; vertical-align: 50%; background: red; animation: clip-fade 500ms linear infinite; }`],
          // R43 F3 visible controls: same-line 40x60 baseline + 50x10 top puts ::after / ::before at y=50..60.
          [`<div style="position:relative;width:110px;height:60px;overflow:clip"><div id="v9" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:40px;height:60px"></span><span style="display:inline-block;width:50px;height:10px;vertical-align:top"></span></div></div>`, `#v9::after { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
          [`<div style="position:relative;width:110px;height:60px;overflow:clip"><div id="v10" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:50px;height:10px;vertical-align:top"></span><span style="display:inline-block;width:40px;height:60px"></span></div></div>`, `#v10::before { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
          // R44 F1/F2 visible controls: text-transform uppercase & transformed siblings keep pre-transform baseline.
          [`<div style="position:relative;width:110px;height:48px;overflow:clip"><div id="v11" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:115px;height:37px">Label</span></div></div>`, `#v11::after { content: "x"; text-transform: uppercase; display: inline-block; width: 10px; height: 10px; background: transparent; color: red; animation: clip-fade 500ms linear infinite; }`],
          [`<div style="position:relative;width:110px;height:60px;overflow:clip"><div id="v12" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:40px;height:60px;transform:translateY(100px)"></span><span style="display:inline-block;width:50px;height:10px"></span></div></div>`, `#v12::after { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
          [`<div style="position:relative;width:110px;height:60px;overflow:clip"><div id="v13" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:40px;height:60px;transform:rotate(45deg)"></span><span style="display:inline-block;width:50px;height:10px;vertical-align:top"></span></div></div>`, `#v13::after { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
          // R45 F1/F2/F3 visible controls: small-caps at 51px, Turkish uppercase i -> İ at 45px, 0x60 / h0 transformed siblings.
          [`<div style="position:relative;width:110px;height:51px;overflow:clip"><div id="v14" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:115px;height:37px">Label</span></div></div>`, `#v14::after { content: "x"; font-variant-caps: small-caps; display: inline-block; width: 10px; height: 10px; background: transparent; color: red; animation: clip-fade 500ms linear infinite; }`],
          [`<div lang="tr" style="position:relative;width:110px;height:45px;overflow:clip"><div id="v15" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:115px;height:37px">Label</span></div></div>`, `#v15::after { content: "i"; text-transform: uppercase; display: inline-block; width: 40px; height: 10px; background: transparent; color: red; animation: clip-fade 500ms linear infinite; }`],
          [`<div style="position:relative;width:110px;height:60px;overflow:clip"><div id="v16" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:0;height:60px;transform:translateY(100px)"></span><span style="display:inline-block;width:50px;height:10px;vertical-align:top"></span></div></div>`, `#v16::after { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
          [`<div style="position:relative;width:110px;height:25px;overflow:clip"><div id="v17" style="width:120px;font:16px/32px sans-serif"><div style="height:0;transform:translateY(100px)"></div></div></div>`, `#v17::after { content: ""; display: inline-block; width: 10px; height: 10px; background: red; animation: clip-fade 500ms linear infinite; }`],
          // R46 visible control: lang="tr" capitalize "i" ("I") is visible at 51px clip.
          [`<div lang="tr" style="position:relative;width:110px;height:51px;overflow:clip"><div id="v18" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:115px;height:37px">Label</span></div></div>`, `#v18::after { content: "i"; text-transform: capitalize; display: inline-block; width: 40px; height: 10px; background: transparent; color: red; animation: clip-fade 500ms linear infinite; }`],
        ] as const) {
          const id = bodyHtml.match(/id="([^"]+)"/)?.[1] ?? "visible";
          const doc = html(bodyHtml, `${fadeCss} ${extraCss}`);
          const livePainted = await measureLive(doc);
          const vis = await verify(doc);
          if (fontDependentVisible.has(id)) {
            expect(vis.map(v => v.code), `${id} (live=${livePainted})`).toEqual(livePainted ? ["REDUCED_MOTION_IGNORED"] : []);
          } else {
            expect(livePainted, `${id}-live`).toBe(true);
            expect(vis.map(v => v.code), `${id} (live=${livePainted})`).toEqual(["REDUCED_MOTION_IGNORED"]);
          }
        }

        // Non-vacuous OS-font-independent semantic contrast assertions:
        // 1. text-transform: uppercase "x" ("X") paints higher than lowercase "X" ("x").
        let sawCaseSeparation = false;
        for (const h of [46, 47, 48, 49, 50]) {
          const upDoc = html(
            `<div style="position:relative;width:110px;height:${h}px;overflow:clip"><div id="cu" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:115px;height:37px">Label</span></div></div>`,
            `${fadeCss} #cu::after { content: "x"; text-transform: uppercase; display: inline-block; width: 10px; height: 10px; background: transparent; color: red; animation: clip-fade 500ms linear infinite; }`,
          );
          const lowDoc = html(
            `<div style="position:relative;width:110px;height:${h}px;overflow:clip"><div id="cl" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:115px;height:37px">Label</span></div></div>`,
            `${fadeCss} #cl::after { content: "X"; text-transform: lowercase; display: inline-block; width: 10px; height: 10px; background: transparent; color: red; animation: clip-fade 500ms linear infinite; }`,
          );
          if (await measureLive(upDoc) && !(await measureLive(lowDoc))) {
            expect((await verify(upDoc)).map(v => v.code), `case-sep-up-${h}`).toEqual(["REDUCED_MOTION_IGNORED"]);
            expect((await verify(lowDoc)).map(v => v.code), `case-sep-low-${h}`).toEqual([]);
            sawCaseSeparation = true;
            break;
          }
        }
        expect(sawCaseSeparation, "uppercase-vs-lowercase-separation").toBe(true);

        // 2. lang="tr" uppercase "i" ("İ") paints higher than en uppercase / lang="" uppercase / lang="tr" capitalize ("I").
        let sawTurkishSeparation = false;
        for (const h of [43, 44, 45, 46, 47, 48]) {
          const trUpDoc = html(
            `<div lang="tr" style="position:relative;width:110px;height:${h}px;overflow:clip"><div id="tru" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:115px;height:37px">Label</span></div></div>`,
            `${fadeCss} #tru::after { content: "i"; text-transform: uppercase; display: inline-block; width: 40px; height: 10px; background: transparent; color: red; animation: clip-fade 500ms linear infinite; }`,
          );
          const enUpDoc = html(
            `<div style="position:relative;width:110px;height:${h}px;overflow:clip"><div id="enu" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:115px;height:37px">Label</span></div></div>`,
            `${fadeCss} #enu::after { content: "i"; text-transform: uppercase; display: inline-block; width: 40px; height: 10px; background: transparent; color: red; animation: clip-fade 500ms linear infinite; }`,
          );
          if (await measureLive(trUpDoc) && !(await measureLive(enUpDoc))) {
            const emptyLangDoc = html(
              `<div lang="tr" style="position:relative;width:110px;height:${h}px;overflow:clip"><div id="eml" lang="" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:115px;height:37px">Label</span></div></div>`,
              `${fadeCss} #eml::after { content: "i"; text-transform: uppercase; display: inline-block; width: 40px; height: 10px; background: transparent; color: red; animation: clip-fade 500ms linear infinite; }`,
            );
            const trCapDoc = html(
              `<div lang="tr" style="position:relative;width:110px;height:${h}px;overflow:clip"><div id="trc" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:115px;height:37px">Label</span></div></div>`,
              `${fadeCss} #trc::after { content: "i"; text-transform: capitalize; display: inline-block; width: 40px; height: 10px; background: transparent; color: red; animation: clip-fade 500ms linear infinite; }`,
            );
            expect(await measureLive(emptyLangDoc), `empty-lang-live-${h}`).toBe(false);
            const trCapLive = await measureLive(trCapDoc);
            expect((await verify(trUpDoc)).map(v => v.code), `tr-up-${h}`).toEqual(["REDUCED_MOTION_IGNORED"]);
            expect((await verify(enUpDoc)).map(v => v.code), `en-up-${h}`).toEqual([]);
            expect((await verify(emptyLangDoc)).map(v => v.code), `empty-lang-${h}`).toEqual([]);
            expect((await verify(trCapDoc)).map(v => v.code), `tr-cap-${h} (live=${trCapLive})`).toEqual(trCapLive ? ["REDUCED_MOTION_IGNORED"] : []);
            sawTurkishSeparation = true;
            break;
          }
        }
        expect(sawTurkishSeparation, "turkish-i-separation").toBe(true);

        // 3. small-caps "x" transitions cleanly from clipped (37px) to visible (56px) on every OS font.
        const scHidden = html(
          `<div style="position:relative;width:110px;height:37px;overflow:clip"><div id="sch" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:115px;height:37px">Label</span></div></div>`,
          `${fadeCss} #sch::after { content: "x"; font-variant-caps: small-caps; display: inline-block; width: 10px; height: 10px; background: transparent; color: red; animation: clip-fade 500ms linear infinite; }`,
        );
        const scVisible = html(
          `<div style="position:relative;width:110px;height:56px;overflow:clip"><div id="scv" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:115px;height:37px">Label</span></div></div>`,
          `${fadeCss} #scv::after { content: "x"; font-variant-caps: small-caps; display: inline-block; width: 10px; height: 10px; background: transparent; color: red; animation: clip-fade 500ms linear infinite; }`,
        );
        expect(await measureLive(scHidden), "small-caps-37-live").toBe(false);
        expect((await verify(scHidden)).map(v => v.code), "small-caps-37").toEqual([]);
        expect(await measureLive(scVisible), "small-caps-56-live").toBe(true);
        expect((await verify(scVisible)).map(v => v.code), "small-caps-56").toEqual(["REDUCED_MOTION_IGNORED"]);

        // R43 F2 & R44 F3 & R45 F4: engine-specific overflow-clip-margin and WebKit zero-height overflow:clip visible.
        for (const [bodyHtml, extraCss] of [
          [`<div style="position:relative;width:110px;height:15px;overflow:clip"><div id="ocm1" style="width:120px;font:16px/32px sans-serif"></div></div>`, `#ocm1::after { content: "X"; display: inline-block; width: 40px; height: 10px; position: relative; top: 20px; background: transparent; color: transparent; text-shadow: 0 -24px red; overflow: clip; overflow-clip-margin: 30px; animation: clip-fade 500ms linear infinite; }`],
          [`<div style="position:relative;width:150px;height:50px;overflow:clip"><div id="ocm2" style="width:120px"></div></div>`, `#ocm2::after { content: "Hello"; display: block; width: 120px; height: 0; overflow: clip; overflow-clip-margin: 20px; color: red; animation: clip-fade 500ms linear infinite; }`],
          [`<div id="ocm3" style="width:120px"></div>`, `#ocm3::after { content: "Hello"; display: block; width: 120px; height: 0; overflow: clip; overflow-clip-margin: 20px; color: red; animation: clip-fade 500ms linear infinite; }`],
          [`<div style="position:relative;width:150px;height:50px;overflow:clip"><div id="ocm4" style="width:120px"></div></div>`, `#ocm4::after { content: "Hello"; display: block; width: 120px; height: 0; overflow: clip visible; color: red; animation: clip-fade 500ms linear infinite; }`],
        ] as const) {
          const id = bodyHtml.match(/id="([^"]+)"/)?.[1] ?? "ocm";
          const doc = html(bodyHtml, `${fadeCss} ${extraCss}`);
          const livePainted = await measureLive(doc);
          const ocmRes = await verify(doc);
          expect(livePainted, `${id}-live`).toBe(browser === "chromium");
          expect(ocmRes.map(v => v.code), `${id} (live=${livePainted})`).toEqual(browser === "chromium" ? ["REDUCED_MOTION_IGNORED"] : []);
        }
      } finally {
        await liveCtx.close();
        await liveBrowser.close();
      }
    }, 150_000);

    test("matches live engine paint for Unicode titlecase capitalize, clipped text decorations, and subpixel-boundary clipped text pseudos", async () => {
      const browserType = browser === "chromium" ? chromium : webkit;
      const execPath = resolveBrowserExecutable(browser, browserType.executablePath());
      const liveBrowser = await browserType.launch({
        headless: true,
        executablePath: execPath,
        ...(browser === "chromium"
          ? { ...chromiumSandboxOptions(process.getuid?.(), process.env.CI), args: ["--disable-gpu", "--disable-dev-shm-usage"] }
          : {}),
      });
      const measureLiveText = async (doc: string) => {
        const srv = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(doc, { headers: { "Content-Type": "text/html; charset=utf-8" } }) });
        const ctx = await liveBrowser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
        const pg = await ctx.newPage();
        try {
          await pg.goto(srv.url.href, { waitUntil: "load" });
          await pg.evaluate(() => {
            for (const a of document.getAnimations()) {
              a.pause();
              a.currentTime = 0;
            }
          });
          const shot0 = await pg.screenshot({ clip: { x: 0, y: 0, width: 320, height: 280 } });
          await pg.evaluate(() => {
            for (const a of document.getAnimations()) a.currentTime = 250;
          });
          const shot250 = await pg.screenshot({ clip: { x: 0, y: 0, width: 320, height: 280 } });
          return Buffer.compare(shot0, shot250) !== 0;
        } finally {
          await ctx.close();
          await srv.stop(true);
        }
      };

      const fadeCss = "@keyframes clip-fade { from { opacity: 1; } to { opacity: 0.1; } }";
      const makeTitleDoc = (contentCss: string, textTransform: string) => html(
        `<div style="position:relative;width:24px;height:80px;overflow:clip"><div id="tc" style="width:64px;height:64px"></div></div>`,
        `${fadeCss} #tc::after { content: "${contentCss}"; display: block; width: 64px; height: 48px; font: 32px/48px Arial; text-align: right; text-transform: ${textTransform}; color: red; animation: clip-fade 500ms linear infinite alternate; }`,
      );
      const makeV15TrLowerDoc = (clipH: number) => html(
        `<div lang="tr" style="position:relative;width:110px;height:${clipH}px;overflow:clip"><div id="v15l" style="width:120px;font:16px/32px sans-serif"><span style="display:inline-block;width:115px;height:37px">Label</span></div></div>`,
        `${fadeCss} #v15l::after { content: "I"; text-transform: lowercase; display: inline-block; width: 20px; height: 20px; line-height: 20px; background: transparent; color: red; animation: clip-fade 500ms linear infinite alternate; }`,
      );

      const docs: Array<[string, string]> = [
        // R47 F1: Unicode titlecase capitalize (ǳ -> ǲ, not Ǳ) vs literal ǲ and literal Ǳ
        ["dz-capitalize", makeTitleDoc("\\01F3", "capitalize")],
        ["dz-literal-title", makeTitleDoc("\\01F2", "none")],
        ["dz-literal-upper", makeTitleDoc("\\01F1", "none")],
        ["dz-uppercase", makeTitleDoc("\\01F3", "uppercase")],
        // R47 F2: Subpixel rasterization boundary on #v15 (lang="tr", I -> ı) across 49..52px
        ["v15-tr-lower-49", makeV15TrLowerDoc(49)],
        ["v15-tr-lower-50", makeV15TrLowerDoc(50)],
        ["v15-tr-lower-51", makeV15TrLowerDoc(51)],
        ["v15-tr-lower-52", makeV15TrLowerDoc(52)],
        // Partially clipped text-decoration, leading spaces, and low-ink glyphs
        ["transparent-underline-clipped", html(
          `<div style="position:relative;width:100px;height:10px;overflow:clip"><div id="tu"></div></div>`,
          `${fadeCss} #tu::after { content: "X"; display: block; width: 40px; height: 30px; font: 20px/30px Arial; color: transparent; text-decoration: underline red; animation: clip-fade 500ms linear infinite alternate; }`,
        )],
        ["transparent-underline-visible", html(
          `<div style="position:relative;width:100px;height:30px;overflow:clip"><div id="tuv"></div></div>`,
          `${fadeCss} #tuv::after { content: "X"; display: block; width: 40px; height: 30px; font: 20px/30px Arial; color: transparent; text-decoration: underline red; animation: clip-fade 500ms linear infinite alternate; }`,
        )],
        ["leading-spaces-clipped", html(
          `<div style="position:relative;width:20px;height:40px;overflow:clip"><div id="ls"></div></div>`,
          `${fadeCss} #ls::after { content: "      X"; white-space: pre; display: block; width: 100px; height: 30px; font: 16px/30px monospace; color: red; animation: clip-fade 500ms linear infinite alternate; }`,
        )],
        ["underscores-clipped", html(
          `<div style="position:relative;width:80px;height:14px;overflow:clip"><div id="us"></div></div>`,
          `${fadeCss} #us::after { content: "___"; display: block; width: 80px; height: 30px; font: 20px/30px Arial; color: red; animation: clip-fade 500ms linear infinite alternate; }`,
        )],
        // R48 F2: text-align-last overrides single-line text-align in both analytic hit and isolated probe (27.25/27.375/27.5/100px)
        ...(["27.25px", "27.375px", "27.5px", "100px"] as const).map((wCss): [string, string] => [
          `text-align-last-left-${wCss}`,
          html(
            `<div style="position:relative;width:14px;height:40px;overflow:clip"><div id="tal"></div></div>`,
            `${fadeCss} #tal::after { content: "X"; display: block; width: ${wCss}; height: 30px; font: 20px/30px Arial; text-align: right; text-align-last: left; color: red; animation: clip-fade 500ms linear infinite alternate; }`,
          ),
        ]),
        ["text-align-last-right-clipped", html(
          `<div style="position:relative;width:14px;height:40px;overflow:clip"><div id="talr"></div></div>`,
          `${fadeCss} #talr::after { content: "X"; display: block; width: 100px; height: 30px; font: 20px/30px Arial; text-align: left; text-align-last: right; color: red; animation: clip-fade 500ms linear infinite alternate; }`,
        )],
        // R48 note: text-overflow: ellipsis propagates to isolated probe
        ["text-overflow-ellipsis-clipped-tail", html(
          `<div style="position:relative;width:14px;height:40px;overflow:clip"><div id="toe" style="margin-left:-34px"></div></div>`,
          `${fadeCss} #toe::after { content: "WWWWW"; display: block; width: 48px; height: 30px; font: 20px/30px Arial; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: red; animation: clip-fade 500ms linear infinite alternate; }`,
        )],
      ];

      let dzCapLive = false;
      try {
        for (const [label, doc] of docs) {
          const livePainted = await measureLiveText(doc);
          if (label === "dz-capitalize") dzCapLive = livePainted;
          const findings = await verify(doc);
          expect(findings.map(v => v.code), label).toEqual(livePainted ? ["REDUCED_MOTION_IGNORED"] : []);
        }
      } finally {
        await liveBrowser.close();
      }

      // R48 F1 & R49: 7/8/9/12 hidden text candidates must NOT exhaust the shadow probe quota OR false-positive when unmeasured (page-wide and Escape).
      for (const hiddenTextCount of [7, 8, 9, 12] as const) {
        const hiddenTexts = Array.from({ length: hiddenTextCount }, (_, i) =>
          `<div style="position:relative;width:20px;height:40px;overflow:clip"><div class="ht" id="ht${i}"></div></div>`,
        ).join("");
        const htCss = `${fadeCss} .ht::after { content: "      X"; white-space: pre; display: block; width: 100px; height: 30px; font: 16px/30px monospace; color: red; animation: clip-fade 500ms linear infinite alternate; }`;
        const quotaDoc = html(
          `${hiddenTexts}<div id="vis-shadow" style="width:32px;height:32px;box-shadow:2px 0 2px -2px red;animation:clip-fade 500ms linear infinite alternate"></div>`,
          htCss,
        );
        const quotaFindings = await verify(quotaDoc);
        expect(quotaFindings.map(v => v.code), `quota-with-shadow-${hiddenTextCount}`).toEqual(["REDUCED_MOTION_IGNORED"]);
      }
      for (const hiddenTextCount of [9, 34] as const) {
        const hiddenTexts = Array.from({ length: hiddenTextCount }, (_, i) =>
          `<div style="position:relative;width:20px;height:40px;overflow:clip"><div class="ht" id="hs${i}"></div></div>`,
        ).join("");
        const shadowlessPage = html(
          hiddenTexts,
          `${fadeCss} .ht::after { content: "      X"; white-space: pre; display: block; width: 100px; height: 30px; font: 16px/30px monospace; color: red; animation: clip-fade 500ms linear infinite alternate; }`,
        );
        expect(await verify(shadowlessPage), `shadowless-page-${hiddenTextCount}`).toEqual([]);
        const shadowlessEscape = dialog(
          `panel.classList.add("closing"); setTimeout(() => close(), 215);`,
          hiddenTexts,
          `@keyframes ht-exit { from { opacity: 1; } to { opacity: 0.1; } }
           .ht::after { content: "      X"; white-space: pre; display: block; width: 100px; height: 30px; font: 16px/30px monospace; color: red; }
           #panel.closing .ht::after { animation: ht-exit 300ms linear forwards; }`,
        );
        expect((await verifyExit("no-motion", shadowlessEscape)).map(v => v.code), `shadowless-escape-${hiddenTextCount}`).toEqual(["ESCAPE_NOT_CLOSED"]);
      }
      // R50: 32+ hidden text candidates before 1 partially visible text candidate must deduplicate identical specs and still detect/settle the visible text (page-wide and Escape).
      {
        const visTailCss = `${fadeCss}
          .ht::after { content: "      X"; white-space: pre; display: block; width: 100px; height: 16px; font: 16px/16px monospace; color: red; animation: clip-fade 500ms linear infinite alternate; }
          #vis-tail::after { content: "X"; display: block; width: 28px; height: 30px; font: 20px/30px Arial; text-align: right; text-align-last: left; color: red; animation: clip-fade 500ms linear infinite alternate; }`;
        const pageWithTrailingVis = await verify(html(`${hidden34}${trailingVis}`, visTailCss));
        expect(pageWithTrailingVis.map(v => v.code), "r50-page-34-hidden-plus-1-visible").toEqual(["REDUCED_MOTION_IGNORED"]);
        const escapeWithTrailingVis = borderlineTextExit(true);
        expect((await verifyExit("timely", escapeWithTrailingVis)).map(v => v.code), "r50-escape-34-hidden-plus-1-visible").toEqual(["REDUCED_MOTION_IGNORED"]);
      }

      // Escape parity: clipped 0px ǳ capitalize must NOT hide a 215ms delayed close (when live paint is 0px).
      if (!dzCapLive) {
        const dzEscapeDoc = dialog(
          `panel.classList.add("closing"); setTimeout(() => close(), 215);`,
          `<div style="position:relative;width:24px;height:80px;overflow:clip"><div id="tce" style="width:64px;height:64px"></div></div>`,
          `@keyframes dz-exit { from { opacity: 1; } to { opacity: 0.1; } }
           #tce::after { content: "\\01F3"; display: block; width: 64px; height: 48px; font: 32px/48px Arial; text-align: right; text-transform: capitalize; color: red; }
           #panel.closing #tce::after { animation: dz-exit 300ms linear forwards; }`,
        );
        const dzEscapeFindings = await verifyExit("no-motion", dzEscapeDoc);
        expect(dzEscapeFindings.map(v => v.code)).toEqual(["ESCAPE_NOT_CLOSED"]);
      }
    }, 60_000);
  });
}

for (const browser of ["chromium", "firefox", "webkit"] as const) {
  const check = test.skipIf(browser !== "chromium" && process.env.CI_ALL_ENGINES !== "1" &&
    !existsSync((browser === "webkit" ? webkit : firefox).executablePath()));

  check(`Gate B3 ${browser} freezes the cap before a screenshot blocks timer delivery`, async () => {
    const engine = new KikuOracleEngine({ browser });
    try {
      const b = await engine.ensureBrowser() as Browser;
      const page = await b.newPage();
      await page.setContent(dialog("panel.animate([{opacity:1},{opacity:.5}],800)"));
      await page.addScriptTag({ content: BROWSER_PROBE_SCRIPT });
      await page.evaluate(() => {
        document.querySelector<HTMLElement>("#trigger")!.click();
        window.__kikuProbe.rememberEscapePanel("#trigger", "aria", "dialog", "#panel", 1, 0, 120);
        performance.now = () => 0;
        // Leave the cap callback queued while the pending-motion deadline runs.
        const schedule = window.setTimeout;
        window.setTimeout = ((fn: () => void, ms: number) => ms === 350 ? 0 : schedule(fn, ms)) as typeof window.setTimeout;
      });
      await page.keyboard.press("Escape");
      const state = await page.evaluate(async () => {
        const probe = window.__kikuProbe;
        await probe.probeBorderlineShadows("escape");
        let now = 100.25;
        performance.now = () => now;
        window.setTimeout = ((fn: () => void, ms: number) => {
          queueMicrotask(() => { now += ms; fn(); });
          return 0;
        }) as typeof window.setTimeout;
        await probe.waitEscapePendingMotion(500);
        const returnedAt = now;
        now = 680;
        document.querySelector("#panel")!.remove();
        return { returnedAt, settled: await probe.settleEscapeMotion(500) };
      });
      expect(state.returnedAt).toBeGreaterThan(350);
      expect(state.settled?.stillOpen).toBe(true);
    } finally {
      await engine.close();
    }
  }, 20000);

  check(`Gate B3 ${browser} detects a 385ms exit even when the shadow probe RPC arrives late`, async () => {
    const engine = new KikuOracleEngine({ browser });
    let body = dialog("panel.animate([{opacity:1},{opacity:.5}],385).finished.then(() => close());");
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(body, {
      headers: { "Content-Type": "text/html" },
    }) });
    try {
      const b = await engine.ensureBrowser() as Browser;
      const newContext = b.newContext.bind(b);
      let delayed = 0;
      b.newContext = async options => {
        const context = await newContext(options);
        context.on("page", page => {
          page.evaluate = new Proxy(page.evaluate, {
            async apply(evaluate, receiver, args) {
              if (String(args[0]).includes('probeBorderlineShadows("escape"')) {
                delayed++;
                await Bun.sleep(400);
              }
              return Reflect.apply(evaluate, receiver, args);
            },
          });
        });
        return context;
      };
      const result = await timedEscape(engine, "late", body, (doc, attempt) => {
        delayed = 0;
        body = doc;
        return engine.verify({ url: server.url.href + "?attempt=" + attempt, viewports: ["1280x800"], timeoutBudgetMs: 10000 });
      });
      expect(delayed).toBe(1);
      expect(result.partialReasons).toBeUndefined();
      expect(result.violations.map(v => v.code)).toContain("ESCAPE_NOT_CLOSED");
    } finally {
      await engine.close();
      await server.stop(true);
    }
  }, 20000);

  check(`Gate B3 ${browser} preserves ESCAPE_NOT_CLOSED when a stall spans 350ms..436ms past an overdue exit`, async () => {
    const engine = new KikuOracleEngine({ browser });
    let currentBody = "";
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(currentBody, {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    }) });
    try {
      for (const [label, stallSetup, extraMarkup] of [
        [
          "coalesced-timer-and-dropped-frame",
          "",
          `<script>
            const origTimer = window.setTimeout.bind(window);
            const origRaf = window.requestAnimationFrame.bind(window);
            let escapeAt = -1;
            window.addEventListener("keydown", e => { if (e.key === "Escape") escapeAt = performance.now(); }, true);
            window.setTimeout = (fn, ms, ...args) =>
              origTimer(fn, escapeAt >= 0 && typeof ms === "number" && ms >= 200 ? ms + 85 : ms, ...args);
            window.requestAnimationFrame = fn => {
              const elapsed = escapeAt >= 0 ? performance.now() - escapeAt : -1;
              return elapsed >= 320 && elapsed < 405 ? origTimer(() => origRaf(fn), 85) : origRaf(fn);
            };
          </script>`,
        ],
        [
          "timer-stall",
          "setTimeout(() => { while (performance.now() - t0 < 436) {} }, 335);",
          "",
        ],
        [
          "raf-stall",
          "const spin = () => { if (performance.now() - t0 >= 330) { while (performance.now() - t0 < 425) {} return; } requestAnimationFrame(spin); }; requestAnimationFrame(spin);",
          "",
        ],
      ] as const) {
        currentBody = dialog(`
          const t0 = performance.now();
          if (document.getAnimations().some(a => !a.effect || a.effect.target === null)) throw new Error("leaked cap animation");
          ${stallSetup}
          panel.animate([{ opacity: 1 }, { opacity: 0.5 }], 385).finished.then(() => close());
        `, extraMarkup);
        const overdue = await timedEscape(engine, "late", currentBody, (doc, attempt) => {
          currentBody = doc;
          return engine.verify({
            url: `${server.url.origin}/?case=${label}&attempt=${attempt}`,
            viewports: ["1280x800"],
            timeoutBudgetMs: 10000,
          });
        });
        expect(overdue.partial, `${browser} ${label} ${JSON.stringify(overdue.partialReasons)}`).toBe(false);
        expect(overdue.partialReasons, `${browser} ${label}`).toBeUndefined();
        const codes = overdue.violations.map(v => v.code);
        expect(codes, `${browser} ${label}`).toContain("ESCAPE_NOT_CLOSED");
        expect(codes, `${browser} ${label}`).toContain("REDUCED_MOTION_IGNORED");
      }

      currentBody = dialog(`
        const t0 = performance.now();
        panel.animate([{ opacity: 1 }, { opacity: 0.5 }], 800);
        setTimeout(() => {
          close();
          while (performance.now() - t0 < 360) {}
        }, 200);
      `);
      const ambiguous = await timedEscape(engine, "delayed-observer", currentBody, (doc, attempt) => {
        currentBody = doc;
        return engine.verify({
          url: `${server.url.origin}/?case=ambiguous&attempt=${attempt}`,
          viewports: ["1280x800"],
          timeoutBudgetMs: 10000,
        });
      });
      expect(ambiguous.partial, `${browser} ambiguous`).toBe(true);
      expect(ambiguous.partialReasons, `${browser} ambiguous`).toEqual(["escape-observation-timeout"]);
      expect(ambiguous.violations.map(v => v.code), `${browser} ambiguous`).not.toContain("ESCAPE_NOT_CLOSED");
    } finally {
      await engine.close();
      await server.stop(true);
    }
  }, 30000);

  check(`Gate B3 r5 ${browser} measures Firefox borderline Escape exits and waits for the 350ms cap on early probe failure`, async () => {
    const borderlineHtml = (closeMode: "never" | "timely" | "overdue", color = "red") => `<!doctype html>
      <html lang="en"><head><meta charset="utf-8"><title>Escape borderline</title>
      <style>
        body{margin:0;background:#fff;color:#111;font:16px Arial}
        button{min-width:88px;min-height:48px}
        #panel{position:fixed;inset:120px auto auto 32px;padding:20px;background:#111;color:#fff}
        @keyframes ht-exit{from{opacity:1}to{opacity:0.1}}
        .ht::after{display:block;height:30px;color:${color};content:"X";width:28px;font:20px/30px Arial;text-align:right;text-align-last:left}
        #panel.closing .ht::after{animation:ht-exit ${closeMode === "timely" ? "180ms" : "60ms"} linear forwards}
      </style></head><body>
      <button id="trigger" aria-haspopup="dialog" aria-controls="panel" aria-expanded="false">Details</button>
      <div id="panel" role="dialog" aria-modal="true" aria-label="Details" hidden>
        <button id="inside">Continue</button>
        <div style="position:relative;width:14px;height:40px;overflow:clip"><div class="ht"></div></div>
      </div>
      <script>
        const trigger = document.getElementById("trigger");
        const panel = document.getElementById("panel");
        const inside = document.getElementById("inside");
        const closePanel = () => {
          window.recordClose?.();
          panel.classList.remove("closing");
          panel.hidden = true;
          trigger.setAttribute("aria-expanded", "false");
          trigger.focus();
        };
        panel.addEventListener("keydown", e => {
          if (e.key === "Tab") { e.preventDefault(); inside.focus(); }
        });
        trigger.onclick = () => {
          trigger.setAttribute("aria-expanded", "true");
          panel.hidden = false;
          inside.focus();
        };
        addEventListener("keydown", e => {
          if (e.key !== "Escape" || panel.hidden) return;
          panel.classList.add("closing");
          ${closeMode === "timely"
            ? 'panel.addEventListener("animationend", closePanel, { once: true });'
            : closeMode === "overdue"
              ? "setTimeout(closePanel, 520);"
              : ""}
        });
      </script></body></html>`;

    let currentDoc = "";
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(currentDoc, { headers: { "Content-Type": "text/html; charset=utf-8" } }),
    });
    const engine = new KikuOracleEngine({ browser });
    try {
      for (const color of ["red", "#ffffff"]) {
        currentDoc = borderlineHtml("never", color);
        const unclosed = await engine.verify({
          url: `${server.url.origin}/?real=never&c=${encodeURIComponent(color)}`,
          viewports: ["1280x800"],
          timeoutBudgetMs: 10000,
        });
        expect(unclosed.partial, `${browser} real never ${color}`).toBe(false);
        expect(unclosed.violations.map(v => v.code), `${browser} real never ${color}`).toContain("ESCAPE_NOT_CLOSED");
        expect(unclosed.violations.map(v => v.code), `${browser} real never ${color}`).toContain("REDUCED_MOTION_IGNORED");
      }

      currentDoc = borderlineHtml("timely", "#ffffff");
      const timely = await timedEscape(engine, "timely", currentDoc, (doc, attempt) => {
        currentDoc = doc;
        return engine.verify({
          url: `${server.url.origin}/?real=timely&attempt=${attempt}`,
          viewports: ["1280x800"],
          timeoutBudgetMs: 10000,
        });
      });
      expect(timely.partial, `${browser} real timely`).toBe(false);
      expect(timely.violations.map(v => v.code), `${browser} real timely`).not.toContain("ESCAPE_NOT_CLOSED");
      expect(timely.violations.map(v => v.code), `${browser} real timely`).toContain("REDUCED_MOTION_IGNORED");

      const probeOwner = engine as unknown as {
        measureIsolatedShadowPainted: (...args: unknown[]) => Promise<boolean | null>;
        shadowProbeCache: Map<string, boolean>;
      };
      const origMeasure = probeOwner.measureIsolatedShadowPainted.bind(engine);
      probeOwner.measureIsolatedShadowPainted = async () => null;
      try {
        for (const mode of ["never", "overdue"] as const) {
          probeOwner.shadowProbeCache.clear();
          currentDoc = borderlineHtml(mode, "red");
          const failedProbeOpen = await engine.verify({
            url: `${server.url.origin}/?null=${mode}`,
            viewports: ["1280x800"],
            timeoutBudgetMs: 10000,
          });
          expect(failedProbeOpen.partial, `${browser} early-null ${mode}`).toBe(false);
          expect(failedProbeOpen.violations.map(v => v.code), `${browser} early-null ${mode}`).toContain("ESCAPE_NOT_CLOSED");
        }

        probeOwner.shadowProbeCache.clear();
        currentDoc = borderlineHtml("timely", "red");
        const failedProbeTimely = await timedEscape(engine, "delayed-observer", currentDoc, (doc, attempt) => {
          probeOwner.shadowProbeCache.clear();
          currentDoc = doc;
          return engine.verify({
            url: `${server.url.origin}/?null=timely&attempt=${attempt}`,
            viewports: ["1280x800"],
            timeoutBudgetMs: 10000,
          });
        });
        expect(failedProbeTimely.partial, `${browser} early-null timely`).toBe(true);
        expect(failedProbeTimely.partialReasons, `${browser} early-null timely`).toEqual(["escape-observation-timeout"]);
        expect(failedProbeTimely.violations.map(v => v.code), `${browser} early-null timely`).not.toContain("ESCAPE_NOT_CLOSED");
      } finally {
        probeOwner.measureIsolatedShadowPainted = origMeasure;
      }
    } finally {
      await engine.close();
      await server.stop(true);
    }
  }, 40000);
}
