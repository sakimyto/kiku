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
    ["floating child", '<div id="panel">Details<span style="position:absolute">Actions</span></div>', "", true],
    ["menu child", '<div id="panel">Details<div role="menu">Actions</div></div>', "", true],
    ["hidden menu", '<div id="panel">Details<div hidden role="menu">Actions</div></div>', "", false],
    ["shadow menu", '<div id="panel">Details<div id="host"></div></div><script>host.attachShadow({mode:"open"}).innerHTML="<div role=menu>Actions</div>"</script>', "", true],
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

  for (const hint of ["", 'data-modal-target="d"']) {
    check(`non-modal show() needs neither containment nor Escape (${hint || "anonymous"})`, async () => {
      const { summary, violations } = await verify(`<button ${hint} onclick="d.show()">Show</button>
        <a href="#">Outside</a><dialog id="d"><button onclick="d.close()">Close</button></dialog>`);
      expect(summary.widgetsDiscovered).toBe(1);
      expect(violations.filter(v => /^(FOCUS_|ESCAPE_)/.test(v.code))).toEqual([]);
    });
    check(`non-modal role dialog still needs Escape (${hint || "anonymous"})`, async () => {
      const { violations } = await verify(`<button ${hint} onclick="d.hidden=false;inside.focus()">Show</button>
        <a href="#">Outside</a><div role="dialog" hidden id="d"><button id="inside">Close</button></div><dialog></dialog>`);
      expect(violations.map(v => v.code)).toContain("ESCAPE_NOT_CLOSED");
      expect(violations.map(v => v.code)).not.toContain("FOCUS_TRAP_ESCAPE");
    });
  }

  for (const [fault, code] of [
    ["entry", "FOCUS_NOT_MOVED_IN"],
    ["trap", "FOCUS_TRAP_ESCAPE"],
    ["return", "FOCUS_NOT_RESTORED"],
  ] as const) {
    check(`showModal() retains its ${fault} check`, async () => {
      const { violations } = await verify(`<button id="launch">Show</button><a href="#" id="away">Outside</a>
        <dialog id="d"><button id="inside">Close</button></dialog>
        <script>
          document.getElementById('launch').onclick=()=>{d.showModal();if('${fault}'==='entry')inside.blur()};
          d.onkeydown=e=>{
            if(e.key==='Tab' && '${fault}'==='trap'){e.preventDefault();d.close();away.focus()}
            if(e.key==='Escape' && '${fault}'==='return'){e.preventDefault();d.close();away.focus()}
          };
        </script>`);
      expect(violations.map(v => v.code)).toContain(code);
    });
  }

  for (const fault of ["none", "entry", "escape", "return"]) {
    check(`custom MicroModal link with ${fault} fault`, async () => {
      const { summary, violations } = await verify(`<a data-custom-open="other">Unrelated</a><div id="other"></div>
        <a id="launch" tabindex="0" data-custom-open="modal-1">Demo Modal</a>
        <div class="modal" id="modal-1" aria-hidden="true" hidden><div id="inner" role="dialog" aria-modal="true">
          <button id="inside">Close</button></div></div><a id="away" href="#">Outside</a>
        <script>const m=document.querySelector('.modal');
          const launch=document.getElementById('launch'),inside=document.getElementById('inside'),away=document.getElementById('away');
          launch.onclick=()=>{m.hidden=false;m.removeAttribute('aria-hidden');${fault === "entry" ? "away.focus()" : "inside.focus()"}};
          document.onkeydown=e=>{
            if(e.key==='Tab' && '${fault}'!=='escape') { e.preventDefault();inside.focus() }
            if(e.key==='Escape' && '${fault}'!=='escape'){m.hidden=true;${fault === "return" ? "away" : "launch"}.focus()}
          }</script>`);
      expect(summary.widgetsDiscovered).toBe(1);
      const codes = violations.map(v => v.code);
      if (fault === "none") expect(codes.filter(c => /^(FOCUS_|ESCAPE_)/.test(c))).toEqual([]);
      if (fault === "entry") expect(codes).toContain("FOCUS_NOT_MOVED_IN");
      if (fault === "escape") {
        expect(codes).toContain("FOCUS_TRAP_ESCAPE");
        expect(codes).toContain("ESCAPE_NOT_CLOSED");
      }
      if (fault === "return") expect(codes).toContain("FOCUS_NOT_RESTORED");
    });
  }

  check("a modal wrapper with only is-open still needs Escape", async () => {
    const { violations } = await verify(`<a data-custom-open="m" onclick="m.hidden=false;m.classList.add('is-open')">Demo</a>
      <div hidden id="m" class="modal"><button>Close</button></div>`);
    expect(violations.find(v => v.code === "ESCAPE_NOT_CLOSED")?.target.selector).toBe("#m");
  });

  check("lazy dialog link survives a missing mount point", async () => {
    const { violations } = await verify(`<a href="#" aria-haspopup="dialog" data-toggle="modal" data-target="#m"
      onclick="document.body.insertAdjacentHTML('beforeend','<dialog id=m>Lazy</dialog>');m.showModal();m.oncancel=e=>e.preventDefault();return false">Launch</a>`);
    expect(violations.find(v => v.code === "ESCAPE_NOT_CLOSED")?.target.selector).toBe("#m");
  });

  check("explicit dialogs survive destructive markers while speculative openers stay out", async () => {
    const { summary, violations } = await verify(`<button data-destructive aria-haspopup="dialog" aria-controls="d"
      onclick="d.hidden=false">Launch</button><div id="d" role="dialog" hidden>Contents</div>
      <div data-destructive><button data-modal-toggle="d">Delete</button><button aria-expanded="false">Erase</button>
      <button>Remove</button></div><dialog></dialog>`);
    expect(summary.widgetsDiscovered).toBe(1);
    expect(violations.map(v => v.code)).toContain("ESCAPE_NOT_CLOSED");
  });

  check("a toggle inside its Flowbite modal is not an opener", async () => {
    const { summary } = await verify(`<div id="m" role="dialog"><button data-modal-toggle="m">Close</button></div>`);
    expect(summary.widgetsDiscovered).toBe(0);
  });

  check("declared popovers run before a speculative click can delete them", async () => {
    const { violations } = await verify(`<button onclick="document.getElementById('toggle')?.remove()">Other</button><dialog></dialog>
      <button id="toggle" aria-haspopup="true" aria-controls="p" onclick="p.hidden=false">Open</button>
      <div id="p" hidden>Options</div>`);
    expect(violations.find(v => v.code === "ESCAPE_NOT_CLOSED")?.target.selector).toBe("#p");
  });

  check("a speculative overlay cannot obstruct the next candidate", async () => {
    const { violations } = await verify(`<button onclick="cover.hidden=false">Other</button>
      <div id="cover" hidden style="position:fixed;inset:0;z-index:10"></div>
      <button onclick="d.show()">Next</button><dialog id="d" style="color:#ccc">Faint</dialog>`);
    expect(violations.find(v => v.code === "COMPUTED_CONTRAST_FAIL")?.target.selector).toBe("#d");
  });

  check("an obstructed speculative button leaves the scan complete", async () => {
    await verify(`<button>Covered</button><dialog></dialog><div style="position:fixed;inset:0"></div>`);
  });

  check("candidate identity survives navigation and a disappearing banner", async () => {
    const { violations } = await verify(`<button id="banner">Banner</button>
      <button onclick="sessionStorage.dismissed=1;location.href='/next'">Navigate</button>
      <button onclick="two.show()">Two</button><button onclick="three.show()">Three</button>
      <dialog id="two" style="color:#ccc">Two</dialog><dialog id="three" style="color:#ccc">Three</dialog>
      <script>if(sessionStorage.dismissed)banner.remove()</script>`);
    expect(violations.filter(v => v.code === "COMPUTED_CONTRAST_FAIL").map(v => v.target.selector).sort()).toEqual(["#three", "#two"]);
  });

  for (const acceptBaseline of [false, true]) {
    check(`disclosure completes old popover checks with acceptBaseline=${acceptBaseline}`, async () => {
      let position = "absolute";
      const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(
        `<button aria-expanded="false" aria-controls="p" onclick="p.hidden=false;this.setAttribute('aria-expanded','true')">Show</button>
        <div hidden id="p" style="position:${position}">Details</div>`, { headers: { "content-type": "text/html" } }) });
      try {
        const opts = { browser, url: server.url.origin, viewports: ["375x812"], timeoutBudgetMs: 8000 };
        const baseline = await engine.verify(opts);
        const id = baseline.violations.find(v => v.code === "ESCAPE_NOT_CLOSED")?.id;
        expect(id).toBeDefined();
        position = "static";
        const result = await engine.verify({ ...opts, acceptBaseline });
        expect(result.partialReasons).toBeUndefined();
        expect(result.partial).toBe(false);
        expect(result.delta?.fixed).toContain(id!);
        expect((await engine.verify(opts)).delta?.fixed).toEqual([]);
      } finally {
        server.stop(true);
      }
    });
  }

  check("only enabled checkbox labels require contrast", async () => {
    const labels = `<label><input type="checkbox" disabled><span style="color:#bbb">Toggle</span></label>
      <label><input type="checkbox"><span id="active" style="color:#bbb">Toggle</span></label>
      <label for="inactive" style="color:#bbb">External</label><input id="inactive" disabled>`;
    for (const body of [labels, `<button aria-controls="p" aria-expanded="false" onclick="p.hidden=false">Show</button><div id="p" hidden>${labels}</div>`]) {
      const { violations } = await verify(body);
      expect(violations.filter(v => v.code === "COMPUTED_CONTRAST_FAIL").map(v => v.target.selector)).toEqual(["#active"]);
    }
  });

  check("inline text clips on either edge and across lines without counting slider tracks", async () => {
    const { violations } = await verify(`<style>.clip{overflow:hidden;width:90px;white-space:nowrap}</style>
      <div class="clip" id="mixed">Hi <b>very long bold clipped text</b></div>
      <div class="clip" id="nested"><span style="display:contents"><b>only bold clipped text</b></span></div>
      <a class="clip" id="wrapped" style="display:block;white-space:normal;height:20px;min-height:0"><span>multi line wrapped link text</span></a>
      <div class="clip" id="rotated" style="transform:rotate(90deg);transform-origin:top left"><b>Long rotated text</b></div>
      <div class="clip" id="left" style="text-indent:-40px">Indented</div>
      <div class="clip"><span style="display:inline-flex;width:500px">Slider track</span></div>`);
    expect(violations.filter(v => v.code === "TEXT_OVERFLOW_CLIP" && v.statePath.includes("initial"))
      .map(v => v.target.selector).sort()).toEqual(["#left", "#mixed", "#nested", "#rotated", "#wrapped"]);
  });

  check("hidden images do not require names, visible images do", async () => {
    const { violations } = await verify(`<img id="hidden" style="visibility:hidden" width="48" height="48">
      <img id="shown" width="48" height="48">`);
    expect(violations.filter(v => v.code === "MISSING_ACCESSIBLE_NAME").map(v => v.target.selector)).toEqual(["#shown"]);
  });

  check("shadow text respects clipping at the host and its ancestor", async () => {
    const { violations } = await verify(`<div id="host" style="width:50px;overflow:hidden"></div>
      <div style="width:50px;overflow:hidden"><div id="ancestor"></div></div><div id="plain"></div>
      <script>for(const el of [host,ancestor,plain]) el.attachShadow({mode:"open"}).innerHTML=
        '<div style="margin-left:80px;width:100px;color:#bbb">Faint</div>'</script>`);
    expect(violations.filter(v => v.code === "COMPUTED_CONTRAST_FAIL").map(v => v.target.selector)).toEqual(["#plain >>> div"]);
  });

  check("subpixel heading contact excludes negative margins, absolute boxes and deep collisions", async () => {
    const { violations } = await verify(`<style>section{position:relative;margin-bottom:40px;width:900px}
      h2,h3{font:20px Arial;margin:0}</style>
      ${["touch", "negative", "negative4", "absolute", "deep", "collapsed"].map(id =>
        `<section><h2>Stack</h2><h3 id="${id}">Buttons stack</h3></section>`).join("")}
      <script>
      const r=document.createRange();r.selectNodeContents(document.querySelector('h2'));
      const h=r.getBoundingClientRect().height;
      for(const section of document.querySelectorAll('section')){
        const [a,b]=section.children;
        a.style.lineHeight=b.style.lineHeight=(h-(b.id==='deep'?5:2))+'px';
        b.style.position=b.id==='absolute'?'absolute':'relative';
        if(b.id==='negative')b.style.marginTop='-3px';
        if(b.id==='negative4')b.style.marginTop='-4px';
        if(b.id==='collapsed'){a.style.height='10px';b.style.marginTop='-4px';continue}
        b.style.transform='translateY('+(a.getBoundingClientRect().bottom-b.getBoundingClientRect().top-.5)+'px)';
      }</script>`);
    expect(violations.filter(v => v.code === "ELEMENT_OVERLAP").map(v => v.target.selector).sort())
      .toEqual(["#absolute", "#collapsed", "#deep", "#negative", "#negative4"]);
  });
}
