// SPDX-License-Identifier: MIT
import { expect, test } from "bun:test";
import { KikuOracleEngine } from "../src/oracle.ts";
import { prepareActionReview, reviewActions } from "../src/action-review.ts";

function menus(mode: string) {
  const trigger = (id: string) => `<button type="button" id="${id}" aria-haspopup="menu"
    aria-expanded="false" aria-controls="${id}-panel">Tools ${id}</button>`;
  const panel = (id: string) => `<div hidden id="${id}-panel" role="menu" tabindex="-1">
    <button role="menuitem">Alpha</button><button role="menuitem">Bravo</button></div>`;
  return `<!doctype html><style>button{height:48px;min-width:90px}</style>
    ${trigger("first")}${mode === "single" ? "" : trigger("second")}${panel("first")}${panel("second")}
    <script>
    const mode = ${JSON.stringify(mode)};
    const first = document.querySelector("#first"), second = document.querySelector("#second");
    const panel = button => document.getElementById(button.getAttribute("aria-controls"));
    if(mode === "nested") panel(first).append(second);
    if(mode === "busy") second.setAttribute("aria-busy","true");
    if(mode === "inert") second.inert = true;
    if(mode === "disabled") second.disabled = true;
    if(mode === "changed") second.id = "replacement";
    function closeMenu(button) {
      button.setAttribute("aria-expanded","false");
      panel(button).hidden = true;
    }
    for(const button of document.querySelectorAll("[aria-haspopup]")) {
      const list = panel(button);
      button.onclick = () => {
        if(button === second && !panel(first).hidden) {
          if(mode === "fixed" || mode === "changed") closeMenu(first);
          if(mode === "late") setTimeout(()=>closeMenu(first), 850);
          if(mode === "navigate") location.hash = "another";
          if(mode === "reload") return location.reload();
        }
        button.setAttribute("aria-expanded","true");
        list.hidden = false; list.focus();
      };
      list.onkeydown = e => {
        if(e.key === "ArrowDown") list.firstElementChild.focus();
        if(e.key === "Escape"){ closeMenu(button); button.focus(); }
      };
    }
    </script>`;
}

test("clicking a sibling menu needs both open panels and a repair on the same pair", async () => {
  let mode = "broken";
  const serve = (read: () => string) => Bun.serve({ hostname: "127.0.0.1", port: 0,
    fetch: () => new Response(menus(read()), { headers: { "Content-Type": "text/html" } }) });
  const server = serve(() => mode);
  const base = serve(() => "broken");
  const engine = new KikuOracleEngine();
  const options = { url: server.url.href, viewports: ["900x700"], timeoutBudgetMs: 8000 };
  try {
    const before = await engine.verify(options);
    expect(before.partial).toBe(false);
    expect(before.violations.map(v => [v.code, v.measured.key, v.measured.siblingMenusOpen]))
      .toEqual([["INVALID_ARIA_STATE", "click", 2]]);
    expect(before.violations[0]!.fixHint.suggestedActions.join(" ")).toContain("aria-expanded");
    for (mode of ["single", "changed", "busy", "late"]) {
      const missing = await engine.verify(options);
      expect(missing.partialReasons, mode).toContain("overlay-recheck-incomplete");
      expect(missing.delta, mode).toBeUndefined();
    }
    mode = "fixed";
    const after = await engine.verify(options);
    expect(after.partial).toBe(false);
    expect(after.violations).toEqual([]);
    expect(after.delta).toEqual({ fixed: [before.violations[0]!.id], remaining: [], newlyIntroduced: [] });
    const review = await reviewActions(engine, options, prepareActionReview(server.url.href, base.url.href));
    expect(review.actionReview?.checks.filter(row => row.outcome === "fixed").map(row => row.action))
      .toEqual(["Click switches sibling menu"]);
    for (mode of ["single", "nested", "disabled", "inert", "busy", "navigate", "reload", "late"]) {
      const result = await engine.verify({ ...options, url: server.url.href + mode });
      expect(result.violations.filter(v => v.measured.siblingMenusOpen), mode).toEqual([]);
    }
  } finally {
    await engine.close();
    server.stop(true);
    base.stop(true);
  }
}, 65_000);
