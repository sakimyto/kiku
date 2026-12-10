import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { type Browser, webkit } from "playwright-core";
import { KikuOracleEngine } from "../src/oracle.ts";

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
    function close(restore = true) { panel.remove(); trigger.setAttribute('aria-expanded', 'false'); if (restore) trigger.focus(); }
    addEventListener('keydown', (e) => { if (e.key === 'Escape' && panel.isConnected && !panel.hidden) { ${exit} } });
  `);
}

for (const browser of ["chromium", "webkit"] as const) {
  const suite = browser === "webkit" && process.env.CI_ALL_ENGINES !== "1" && !existsSync(webkit.executablePath())
    ? describe.skip : describe;
  suite(`motion and Escape oracle (${browser})`, () => {
    const engine = new KikuOracleEngine({ browser });
    afterAll(() => engine.close());

    async function verify(document: string) {
      const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(document, {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      }) });
      try {
        const report = await engine.verify({ url: server.url.href, viewports: ["1280x800"], timeoutBudgetMs: 10_000 });
        expect(report.partial, JSON.stringify(report.partialReasons)).toBe(false);
        return report.violations.filter(v =>
          v.code === "REDUCED_MOTION_IGNORED" || v.code === "ESCAPE_NOT_CLOSED" || v.code === "FOCUS_NOT_RESTORED");
      } finally {
        await server.stop(true);
      }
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
    });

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
    });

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
        const findings = await verify(dialog(
          type === "waapi"
            ? "panel.firstElementChild.animate([{opacity:1},{opacity:.5}], 180).finished.then(() => close());"
            : type === "css-transition"
              ? "panel.firstElementChild.addEventListener('transitionend', () => close(), {once:true}); panel.setAttribute('data-closing', '');"
              : "panel.addEventListener('animationend', () => close(), {once:true}); panel.setAttribute('data-closing', '');",
          "", type === "css-transition" ? "#panel button { transition: opacity 180ms; } #panel[data-closing] button { opacity:.5; }"
            : type === "css-animation" ? "#panel[data-closing] { animation: exit 180ms; }" : ""));
        expect(findings).toHaveLength(1);
        expect(findings[0]).toMatchObject({ code: "REDUCED_MOTION_IGNORED", severity: "warn",
          target: { selector: "#panel" }, measured: { durationMs: 180, maxAllowedMs: 16, animationType: type, infinite: 0 } });
      });
    }

    test("reports focus not restored even after Escape exit completes", async () => {
      const findings = await verify(dialog("panel.firstElementChild.focus(); panel.animate([{opacity:1},{opacity:.5}], 180).finished.then(() => close(false));"));
      expect(findings.map(v => v.code).sort()).toEqual(["FOCUS_NOT_RESTORED", "REDUCED_MOTION_IGNORED"]);
    });

    test("waits for focus when Escape has already made the still-mounted panel invisible", async () => {
      const findings = await verify(dialog(`
        panel.firstElementChild.focus();
        trigger.setAttribute('aria-expanded', 'false');
        panel.style.visibility = 'hidden';
        panel.animate([{opacity:1},{opacity:.5}], 180).finished.then(() => close());`));
      expect(findings.map(v => v.code)).toEqual(["REDUCED_MOTION_IGNORED"]);
    });

    test("does not report reduced motion or wait on a closing marker with only an inert static transition declaration", async () => {
      // Static transition: color 180ms on a [data-state="closed"] panel where Escape does not animate
      // color must NOT emit a false REDUCED_MOTION_IGNORED or mask a broken/delayed Escape teardown.
      const findings = await verify(dialog(`
        panel.setAttribute('data-state', 'closed');
        setTimeout(() => close(), 250);`, "", '#panel[data-state="closed"] { transition: color 180ms; }'));
      expect(findings.map(v => v.code)).toEqual(["ESCAPE_NOT_CLOSED"]);
    });

    test("settles a transition that starts on the animation frame after a closing marker is committed", async () => {
      const findings = await verify(dialog(`
        panel.setAttribute('data-ending-style', '');
        requestAnimationFrame(() => {
          panel.addEventListener('animationend', () => close(), {once:true});
          panel.classList.add('animating-out');
        });`, "", "#panel.animating-out { animation: exit 180ms; }"));
      expect(findings.map(v => v.code)).toEqual(["REDUCED_MOTION_IGNORED"]);
      expect(findings[0]?.measured.durationMs).toBe(180);
    });

    test("does not wait for an infinite spinner inside an overlay whose Escape handler is broken", async () => {
      // Unrelated teardown inside the settling window would mask the broken handler if the spinner caused a wait.
      const findings = await verify(dialog("setTimeout(() => close(), 250);", '<div class="tile spinner"></div>',
        ".spinner { animation: spin 1s infinite linear; }"));
      expect(findings.map(v => v.code)).toEqual(["ESCAPE_NOT_CLOSED"]);
    });

    test("does not mistake a pre-existing finite entrance for an Escape exit", async () => {
      const findings = await verify(dialog("setTimeout(() => close(), 250);", '<div class="tile entrance"></div>',
        "#panel:not([hidden]) .entrance { animation: spin 2s linear; }"));
      expect(findings.map(v => v.code)).toEqual(["ESCAPE_NOT_CLOSED"]);
    });

    test("does not mask broken Escape closure with a stationary no-op WAAPI animation (opacity: 1 -> 1 or translateX(0px) -> translateX(0%))", async () => {
      for (const animJs of [
        "panel.firstElementChild.animate([{ opacity: 1 }, { opacity: 1 }], 300);",
        "panel.firstElementChild.animate([{ transform: 'translateX(0px)' }, { transform: 'translateX(0%)' }], 300);",
      ]) {
        const findings = await verify(dialog(`${animJs} setTimeout(() => close(), 250);`));
        expect(findings.map(v => v.code)).toEqual(["ESCAPE_NOT_CLOSED"]);
      }
    });

    test("settles a WAAPI exit with implicit endpoints (offset 0.25 and 0.75 sharing opacity 0.3)", async () => {
      const findings = await verify(dialog(
        "panel.animate([{ opacity: 0.3, offset: 0.25 }, { opacity: 0.3, offset: 0.75 }], 180).finished.then(() => close());"
      ));
      expect(findings.map(v => v.code)).toEqual(["REDUCED_MOTION_IGNORED"]);
      expect(findings[0]?.measured.durationMs).toBe(180);
    });

    test("enforces the 350ms wall-clock budget from Escape press even after initial frame waits", async () => {
      const findings = await verify(dialog("panel.animate([{opacity:1},{opacity:.5}], 385).finished.then(() => close());"));
      expect(findings.map(v => v.code).sort()).toEqual(["ESCAPE_NOT_CLOSED", "REDUCED_MOTION_IGNORED"]);
    });

    test("still reports a panel that remains open beyond the finite-exit wait cap", async () => {
      const findings = await verify(dialog("panel.animate([{opacity:1},{opacity:.5}], 2000).finished.then(() => close());"));
      expect(findings.map(v => v.code).sort()).toEqual(["ESCAPE_NOT_CLOSED", "REDUCED_MOTION_IGNORED"]);
    });

    test("lets a CSS tooltip exit finish with the pointer still on the trigger", async () => {
      const findings = await verify(html(`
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
          tip.addEventListener('animationend', () => { tip.hidden = true; tip.removeAttribute('data-closing'); }, {once:true});
          tip.setAttribute('data-closing', '');
        });
      `));
      expect(findings.map(v => v.code)).toEqual(["REDUCED_MOTION_IGNORED"]);
      expect(findings[0]?.measured.durationMs).toBe(150);
    });
  });
}
