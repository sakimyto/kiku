// SPDX-License-Identifier: MIT
import { expect, test } from "bun:test";
import { KikuOracleEngine } from "../src/oracle.ts";
import { prepareActionReview, reviewActions } from "../src/action-review.ts";

function tabs(mode: string) {
  return `<div role="tablist"><button id="start" role="tab" aria-selected="true" aria-controls="first">First</button>
    <button id="next" role="tab" aria-selected="false" aria-controls="second" tabindex="-1">Second</button></div>
    <section><div role="tabpanel" id="first">Alpha</div></section><div role="tabpanel" id="second" hidden>Beta</div>
    <script>
      start.onkeydown = e => {
        if (e.key !== "ArrowRight") return;
        e.preventDefault();
        next.focus();
        if (mode === "manual") return;
        start.setAttribute("aria-selected","false");
        next.setAttribute("aria-selected","true");
        second.hidden = false;
        if (mode === "fixed") first.setAttribute("aria-hidden","true");
        if (mode === "hidden") first.hidden = true;
        if (mode === "display") first.parentElement.style.display = "none";
        if (mode === "visibility") first.style.visibility = "hidden";
        if (mode === "inert") first.parentElement.inert = true;
        if (mode === "removed") first.remove();
        if (mode === "shared") next.setAttribute("aria-controls","first");
        if (mode === "broken") first.style.cssText = "position:absolute;clip:rect(0,0,0,0);height:0";
      };
    </script>`;
}

function options(mode: string) {
  return `<input role="combobox" id="field" aria-label="Search" aria-expanded="false" aria-controls="${mode === "other" ? "other" : "choices"}">
    <button id="start" type="button" aria-haspopup="listbox" aria-expanded="false" aria-controls="choices">Pick</button>
    <div hidden id="choices" role="listbox" tabindex="0"><div role="option" aria-selected="true">A</div></div>
    <script>
      start.onclick = () => {
        if (mode === "closed") return;
        choices.hidden = false;
        start.setAttribute("aria-expanded","true");
        if (mode === "empty") choices.firstElementChild.hidden = true;
        if (mode === "fixed") field.setAttribute("aria-expanded","true");
        if (mode === "deferred") setTimeout(() => field.setAttribute("aria-expanded","true"), 350);
        if (mode === "broken") field.removeAttribute("aria-expanded");
        if (mode !== "stale") field.disabled = true;
        choices.focus();
      };
      choices.onkeydown = e => {
        if (e.key !== "Escape") return;
        choices.hidden = true;
        field.disabled = false;
        field.setAttribute("aria-expanded","false");
        start.setAttribute("aria-expanded","false");
        start.focus();
      };
    </script>`;
}

function listbox(mode: string) {
  return `<button type="button" id="start" aria-haspopup="listbox" aria-expanded="false" aria-controls="choices">Pick</button>
    <div id="choices" role="listbox" tabindex="0" hidden><div role="option" aria-selected="true">A</div></div>
    <script>
      if (mode === "disabled") start.disabled = true;
      let touch = false;
      start.addEventListener("touchstart", e => {
        touch = e.isTrusted;
        if (mode === "broken" && touch) e.preventDefault();
      }, {passive:false});
      start.onclick = () => {
        if (mode === "noop") return;
        if (mode === "deferred" && touch) {
          touch = false;
          return setTimeout(start.onclick, 420);
        }
        start.setAttribute("aria-expanded","true");
        choices.hidden = false;
        choices.focus();
      };
      choices.onkeydown = e => {
        if (e.key !== "Escape") return;
        choices.hidden = true;
        start.setAttribute("aria-expanded","false");
        start.focus();
      };
    </script>`;
}

function toggle(mode: string) {
  if (mode === "custom") return `<button type="button" id="start" role="checkbox" aria-disabled="true"
    aria-checked="false" onclick="setTimeout(() => this.setAttribute('aria-checked','true'), 300)">Alerts</button>`;
  return `<input id="start" type="checkbox" role="switch" aria-label="Alerts" aria-disabled="true" aria-checked="false">
    <script>
      if (mode === "native") start.disabled = true;
      if (mode === "busy") start.setAttribute("aria-busy", "true");
      if (mode === "destructive") start.setAttribute("data-destructive", "");
      start.onclick = e => {
        if (mode === "fixed") e.preventDefault();
        if (mode === "restore") setTimeout(() => start.checked = false, 320);
      };
    </script>`;
}

const cases = [
  [tabs, "Arrow hides inactive tabpanel", "ArrowRight", ["hidden", "display", "visibility", "inert", "removed", "manual", "shared"]],
  [options, "Click syncs combobox expanded state", "click", ["closed", "other", "empty", "deferred"]],
  [listbox, "Touch opens listbox", "touch", ["noop", "disabled", "deferred"]],
  [toggle, "Click preserves disabled state", "click", ["busy", "native", "destructive", "restore"]],
] as const;

for (const [render, action, key, clean] of cases) {
  test(action, async () => {
    let mode = "broken";
    const serve = (read: () => string) => Bun.serve({
      hostname: "127.0.0.1", port: 0, fetch() {
        const value = read();
        return new Response(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
          <style>button,input,[role=option]{min-width:68px;min-height:48px}</style>
          <script>const mode = ${JSON.stringify(value)};</script>${render(value)}`, { headers: { "Content-Type": "text/html" } });
      },
    });
    const server = serve(() => mode);
    const base = serve(() => "broken");
    const engine = new KikuOracleEngine();
    const verify = { url: server.url.href, emulateIPhone: render === listbox, targetSelector: "#start",
      viewports: [render === listbox ? "390x760" : "900x700"], timeoutBudgetMs: 6500 };
    try {
      const before = await engine.verify(verify);
      expect(before.violations.map(v => [v.code, v.measured.key])).toEqual([["INVALID_ARIA_STATE", key]]);
      expect(before.partial).toBe(false);
      if (render === listbox) expect((await engine.verify({ ...verify, emulateIPhone: false })).violations).toEqual([]);
      mode = render === tabs ? "manual" : clean[0];
      const missed = await engine.verify(verify);
      expect(missed.delta).toBeUndefined();
      expect(missed.partialReasons).toContain("overlay-recheck-incomplete");
      mode = "fixed";
      const fixed = await engine.verify(verify);
      expect(fixed.partial).toBe(false);
      expect(fixed.violations).toEqual([]);
      expect(fixed.delta).toEqual({ fixed: [before.violations[0]!.id], remaining: [], newlyIntroduced: [] });
      const review = await reviewActions(engine, verify, prepareActionReview(server.url.href, base.url.href));
      expect(review.actionReview?.checks.filter(c => c.outcome === "fixed").map(c => c.action)).toEqual([action]);
      if (render === options || render === toggle) {
        mode = render === options ? "stale" : "custom";
        const alternate = await engine.verify({ ...verify, url: server.url.href + mode });
        expect(alternate.violations.map(v => [v.code, v.measured.key])).toEqual([["INVALID_ARIA_STATE", "click"]]);
      }
      for (mode of clean) {
        const result = await engine.verify({ ...verify, url: server.url.href + mode });
        expect(result.violations, mode).toEqual([]);
      }
    } finally {
      await engine.close();
      server.stop(true);
      base.stop(true);
    }
  }, 35_000);
}
