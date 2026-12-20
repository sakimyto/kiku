import { afterAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import * as playwright from "playwright-core";
import { KikuOracleEngine } from "../src/oracle.ts";

for (const browser of ["chromium", "firefox", "webkit"] as const) {
  const engine = new KikuOracleEngine({ browser });
  afterAll(() => engine.close());
  const check = (name: string, run: () => Promise<void>) =>
    test.skipIf(browser !== "chromium" && process.env.CI_ALL_ENGINES !== "1" && !existsSync(playwright[browser].executablePath()))(
      `${browser} ${name}`, run, 30000);

  async function verify(body: string, targetSelector?: string) {
    const html = `<!doctype html><html lang="en"><title>Widgets</title>
      <style>body{margin:0;color:#111;background:white;font:16px Arial}
        button,a{display:inline-block;min-width:80px;min-height:48px;color:#111;background:white}
        :focus{outline:3px solid blue} [hidden]{display:none!important}</style>
      <body><main>${body}</main></body></html>`;
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () =>
      new Response(html, { headers: { "content-type": "text/html" } }) });
    try {
      const result = await engine.verify({ browser, url: server.url.origin, viewports: ["375x812"],
        timeoutBudgetMs: 8000, ...(targetSelector ? { targetSelector } : {}) });
      expect(result.partialReasons).toBeUndefined();
      expect(result.partial).toBe(false);
      if (targetSelector) expect(result.summary.statesExplored).toBeGreaterThan(0);
      return result;
    } finally {
      server.stop(true);
    }
  }

  for (const [name, panel, hint, overlay] of [
    ["block", '<div id="panel">Details</div>', "", false],
    ["definition", '<dd id="panel">Details</dd>', 'aria-haspopup="false"', false],
    ["wrapper", '<section style="position:fixed"><div id="panel">Details</div></section>', "", true],
    ["dialog", '<div role="dialog" id="panel">Details</div>', "", true],
    ["hint", '<div id="panel">Details</div>', 'aria-haspopup="true"', true],
    ["removed hint", '<div id="panel">Details</div>', 'aria-haspopup="true"', true],
  ] as const) {
    check(`Escape requirement for ${name}`, async () => {
      const { violations } = await verify(`<div style="position:relative">
        <button id="toggle" aria-expanded="false" aria-controls="panel" ${hint}
          onclick="panel.hidden=false;this.setAttribute('aria-expanded','true');${name === "removed hint" ? "this.removeAttribute('aria-haspopup')" : ""}">Details</button>
        ${panel.replace('id="panel"', 'id="panel" hidden style="color:#eee"')}</div>`, "#toggle");
      expect(violations.some(v => v.code === "COMPUTED_CONTRAST_FAIL" && v.target.selector === "#panel")).toBe(true);
      expect(violations.some(v => v.code === "ESCAPE_NOT_CLOSED")).toBe(overlay);
    });
  }

  check("hidden groups and inactive links do not produce contrast or size failures", async () => {
    const { violations } = await verify(`<style>a{color:#eee}</style>
      <div style="opacity:0;pointer-events:none;transform:scale(.2)"><a id="offer" href="#deal">See offer</a></div>
      <div style="content-visibility:hidden"><a id="hidden" href="#deal">Offer</a></div>
      <a disabled class="button" id="disabled">Link</a><span role="button" disabled style="color:#eee">Later</span>
      <div style="visibility:hidden"><a style="visibility:visible" class="button" href="/x" id="active">Go</a></div>`);
    expect(violations.filter(v => v.code === "COMPUTED_CONTRAST_FAIL").map(v => v.target.selector)).toEqual(["#active"]);
    expect(violations.some(v => v.code === "TAP_TARGET_TOO_SMALL" && v.target.selector === "#offer")).toBe(false);
  });

  check("only visible sibling text and direct text overflow count", async () => {
    const { violations } = await verify(`<style>
      .tabs{width:150px;overflow:hidden}.row{display:flex;width:300%}
      .row div{width:150px} .clip{width:60px;white-space:nowrap;overflow:hidden}
      </style><div style="display:flex">
      <div class="tabs">First<div class="row"><div>Visible</div><div><div class="clip">Offscreen slide</div></div></div></div>
      <div class="tabs">Second<div>Neighbour</div></div></div>
      <div id="clipped" class="clip">Long direct text</div>
      <div>Overlapping</div><div id="collision" style="margin-top:-12px">Overlapping</div>`);
    const targets = (code: string) => violations.filter(v => v.code === code && v.statePath.includes("initial")).map(v => v.target.selector);
    expect(targets("TEXT_OVERFLOW_CLIP")).toEqual(["#clipped"]);
    expect(targets("ELEMENT_OVERLAP")).toEqual(["#collision"]);
  });

  check("font leading at touching heading edges differs from a negative margin", async () => {
    const { violations } = await verify(`<style>h2,h3{font:20px Arial;margin:0}</style>
      <h2>Heading</h2><h3 id="next">Subheading</h3>
      <h2 style="margin-top:30px">Heading</h2><h3 id="overlap" style="margin-top:-10px">Subheading</h3>
      <script>const range=document.createRange();range.selectNodeContents(document.querySelector("h2"));
      for(const h of document.querySelectorAll("h2,h3")) h.style.lineHeight=(range.getBoundingClientRect().height-2)+"px";</script>`);
    expect(violations.filter(v => v.code === "ELEMENT_OVERLAP").map(v => v.target.selector)).toEqual(["#overlap"]);
  });

  check("an internal code scroller cannot cause page overflow", async () => {
    const { violations } = await verify(`<pre style="overflow-x:auto;width:327px"><code id="code" style="display:block;width:1500px">Example</code></pre>
      <div id="banner" style="width:380px">Banner</div>`);
    expect(violations.find(v => v.code === "HORIZONTAL_SCROLL")?.target.selector).toBe("#banner");
  });

  check("a MicroModal link opens the inner dialog and exposes broken containment and Escape", async () => {
    const { violations, summary } = await verify(`<style>#modal-1:not(.is-open){display:none}</style>
      <a href="javascript:;" data-micromodal-trigger="modal-1" onclick="document.getElementById('modal-1').classList.add('is-open');inside.focus()">Launch</a>
      <button>Outside</button><div id="modal-1"><div id="modal" role="dialog" aria-modal="true">
      <button id="inside">Inside</button></div></div>`);
    expect(summary.widgetsDiscovered).toBeGreaterThan(0);
    expect(violations.find(v => v.code === "ESCAPE_NOT_CLOSED")?.target.selector).toBe("#modal");
    expect(violations.some(v => v.code === "FOCUS_TRAP_ESCAPE")).toBe(true);
  });

  check("a disclosure still explores its newly revealed overlay", async () => {
    const { violations } = await verify(`<div style="position:fixed">
      <button id="outer" aria-expanded="false" aria-controls="panel"
        onclick="panel.hidden=false;this.setAttribute('aria-expanded','true')">More</button>
      <div id="panel" hidden><button aria-haspopup="true" aria-controls="nested"
        onclick="nested.hidden=false">Options</button><div id="nested" hidden>Choices</div></div></div>`, "#outer");
    expect(violations.filter(v => v.code === "ESCAPE_NOT_CLOSED").map(v => v.target.selector)).toEqual(["#nested"]);
  });

  check("speculative clicks ignore existing dialogs and stop at four eligible buttons", async () => {
    const { summary, violations } = await verify(`<div role="dialog" aria-label="Existing">Already visible</div>
      <dialog id="d"><button>Inside</button></dialog>
      <form><button>Submit</button></form><button type="reset">Reset</button>
      <button data-destructive>Delete</button><button disabled>Disabled</button>
      <button>One</button><button>Two</button><button>Three</button><button>Four</button><button>Five</button>
      <script>for(const b of document.querySelectorAll('button')) {
        if(!['One','Two','Three','Four'].includes(b.textContent)) b.onclick=()=>d.showModal()
      }</script>`);
    expect(summary.widgetsDiscovered).toBe(4);
    expect(summary.statesExplored).toBe(5);
    expect(violations).toEqual([]);
  });

  check("a referenced dialog disables speculation and invalid or navigating links stay out", async () => {
    const { summary, violations } = await verify(`<button>Other</button>
      <a href="/elsewhere" data-modal-target="d">Leave</a>
      <a href="#" data-micromodal-trigger="absent">Missing</a>
      <button data-bs-toggle="modal" data-bs-target="#d" onclick="d.showModal()">Launch</button>
      <dialog id="d"><button>Close</button></dialog>`);
    expect(summary.widgetsDiscovered).toBe(1);
    expect(violations).toEqual([]);
  });

  for (const fault of ["escape", "clean", "unrelated"] as const) {
    check(`an unannotated native dialog button with ${fault} behavior`, async () => {
      const { violations, summary } = await verify(`<button id="open">Open</button>
        <dialog id="d"><button>Close</button></dialog>
        <script>document.querySelector('#open').addEventListener("click", () => {
          ${fault === "unrelated" ? "" : "d.showModal()"}
        });${fault === "escape" ? "d.oncancel=e=>e.preventDefault()" : ""}</script>`);
      expect(summary.widgetsDiscovered).toBe(1);
      expect(summary.statesExplored).toBeGreaterThan(0);
      if (fault === "escape") expect(violations.find(v => v.code === "ESCAPE_NOT_CLOSED")?.target.selector).toBe("#d");
      else expect(violations).toEqual([]);
    });
  }
}
