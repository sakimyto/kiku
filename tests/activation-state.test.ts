// SPDX-License-Identifier: MIT
import { expect, test } from "bun:test";
import { KikuOracleEngine, type VerifyOptions } from "../src/oracle.ts";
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

const phone = { emulateIPhone: true, viewports: ["390x760"] };
const fullPage = { targetSelector: undefined };

function fixture(html: string, mode = "broken") {
  return Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch: () => new Response(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
      <style>button,input,[role=option]{min-width:68px;min-height:48px}</style>
      <script>
        const mode = ${JSON.stringify(mode)};
        function frames(count, done) {
          requestAnimationFrame(() => count === 1 ? done() : frames(count - 1, done));
        }
      </script>${html}`, { headers: { "Content-Type": "text/html" } }),
  });
}

async function inspect(html: string, settings: Partial<VerifyOptions> = {}, mode = "broken", baseline?: string) {
  const server = fixture(html, mode);
  const base = baseline ? fixture(baseline) : undefined;
  const engine = new KikuOracleEngine();
  try {
    const verify = { url: server.url.href, viewports: ["900x700"], targetSelector: "#start",
      timeoutBudgetMs: 9000, ...settings };
    const report = base
      ? await reviewActions(engine, verify, prepareActionReview(server.url.href, base.url.href))
      : await engine.verify(verify);
    expect(report.summary.pageErrors ?? []).toEqual([]);
    return report;
  } finally {
    await engine.close();
    server.stop(true);
    base?.stop(true);
  }
}

function onArrow(effect: string) {
  return tabs("exit").replace('if (mode === "broken")', `${effect}; if (mode === "broken")`);
}

const browsers = process.env.CI_ALL_ENGINES === "1" ? ["chromium", "firefox", "webkit"] as const : ["chromium"] as const;
const deadArrow = tabs("broken").replace("ArrowRight", "Enter");
const restoreSelection = `start.setAttribute("aria-selected", "true");
  next.setAttribute("aria-selected", "false");
  second.hidden = true;`;
for (const browser of browsers) {
  for (const [movement, mode, html] of [
    ["selection and focus", "exit", onArrow(`setTimeout(() => { ${restoreSelection} start.focus() }, 50)`)],
    ["manual focus", "manual", tabs("manual").replace("next.focus();",
      "next.focus(); setTimeout(() => start.focus(), 50);")],
    ["selection", "exit", onArrow(`setTimeout(() => { ${restoreSelection} }, 50)`).replace("next.focus();", "")],
  ] as const) {
    test(`${browser} reports broken navigation when the tab snaps back after 50ms (${movement})`, async () => {
      const result = await inspect(html, { browser }, mode);
      expect(result.violations.map(v => [v.code, v.measured.key])).toEqual([["KEYBOARD_NAV_BROKEN", "ArrowRight"]]);
      expect(result.partial).toBe(false);
    }, 15_000);

    test(`${browser} keeps the arrow failure when the tab snaps back after 50ms (${movement})`, async () => {
      const result = await inspect(html, { browser }, mode, deadArrow);
      expect(result.actionReview?.checks.filter(c => c.action === "ArrowRight tab navigation")
        .map(c => c.outcome)).toEqual(["remaining"]);
      expect(result.partial).toBe(false);
    }, 15_000);
  }
}

for (const [action, reason, baseline, mode, update, render] of [
  ["Arrow hides inactive tabpanel", "tab-panel-incomplete", tabs("broken"), "exit", "first.hidden = true", onArrow],
  ["Click syncs combobox expanded state", "combobox-expanded-incomplete", options("broken"), "fixed",
    'field.setAttribute("aria-expanded","true")',
    (effect: string) => options("fixed").replace('field.setAttribute("aria-expanded","true")', effect)],
  ["Click preserves disabled state", "disabled-toggle-incomplete", toggle("broken"), "restore", "start.checked = false",
    (effect: string) => toggle("restore").replace("setTimeout(() => start.checked = false, 320)", effect)],
] as const) {
  for (const browser of browsers) {
    for (const delay of browser === "chromium" ? [450, 650, 1500] : [450]) {
      test(`${browser} waits for a ${delay}ms timer after two frames for ${action}`, async () => {
        const timer = `setTimeout(() => ${update}, ${delay})`;
        const schedule = delay === 650 ? `Promise.resolve().then(() => ${timer})` : timer;
        const html = render(`frames(2, () => ${schedule})`);
        const result = await inspect(html, { browser }, mode, delay === 1500 ? undefined : baseline);
        expect(result.violations).toEqual([]);
        if (delay === 1500) {
          expect(result.partial).toBe(true);
          expect(result.partialReasons).toContain(reason);
        } else {
          expect(result.partial).toBe(false);
          expect(result.actionReview?.checks).toContainEqual(expect.objectContaining({ action, outcome: "fixed" }));
        }
      }, 15_000);
    }
  }
}

for (const [name, effect] of [
  ["a timer started on keydown", "setTimeout(() => first.hidden = true, 500)"],
  ["a long leave transition", "frames(2, () => setTimeout(() => first.hidden = true, 700))"],
  ["eight frames", "frames(8, () => setTimeout(() => first.hidden = true, 450))"],
] as const) {
  test(`A tab switch waits for panel removal after ${name}`, async () => {
    const result = await inspect(onArrow(effect), {}, "exit", tabs("broken"));
    expect(result.violations).toEqual([]);
    expect(result.partial).toBe(false);
    expect(result.actionReview?.checks).toContainEqual(expect.objectContaining({
      action: "Arrow hides inactive tabpanel", outcome: "fixed",
    }));
  }, 15_000);
}

for (const [name, effect] of [
  ["child animation", `first.innerHTML = "<div>Alpha</div>";
    first.firstChild.animate([{opacity:1},{opacity:0}], 480).finished.then(() => first.hidden = true)`],
  ...[2, 5].map(n => [`${n} frame fade`, `let n = ${n};
    requestAnimationFrame(function fade() {
      first.style.opacity = --n / ${n};
      if (n) requestAnimationFrame(fade); else first.hidden = true;
    })`] as const),
] as const) {
  test(`An inactive panel can finish a ${name}`, async () => {
    const result = await inspect(onArrow(effect), {}, "exit", tabs("broken"));
    expect(result.actionReview?.checks).toContainEqual(expect.objectContaining({
      action: "Arrow hides inactive tabpanel", outcome: "fixed",
    }));
    expect(result.violations).toEqual([]);
    expect(result.partial).toBe(false);
  }, 15_000);
}

for (const [name, effect] of [
  ["child animation", `first.innerHTML = "<div>Alpha</div>";
    first.firstChild.animate([{opacity:1},{opacity:0}], 2000)`],
  ["moving child", `first.innerHTML = "<div>Alpha</div>";
    requestAnimationFrame(function move(t) {
      first.firstChild.style.transform = "translateX(" + t % 20 + "px)";
      requestAnimationFrame(move);
    })`],
] as const) {
  test(`An unfinished ${name} leaves panel exposure unconfirmed`, async () => {
    const result = await inspect(onArrow(effect), {}, "exit");
    expect(result.violations).toEqual([]);
    expect(result.partialReasons).toContain("tab-panel-incomplete");
  });
}

for (const effect of ['first.removeAttribute("id")', 'first.id = "other"', 'start.removeAttribute("aria-controls")']) {
  for (const targeted of [true, false]) {
    test(`${targeted ? "Target" : "Page"} review still finds an exposed panel after ${effect}`, async () => {
      const result = await inspect(onArrow(effect), targeted ? {} : fullPage, "exit", tabs("broken"));
      expect(result.actionReview?.checks.filter(c => c.action === "Arrow hides inactive tabpanel")
        .map(c => c.outcome)).toEqual(["remaining"]);
      expect(result.violations.filter(v => v.measured.inactivePanelExposed)).toHaveLength(1);
    }, 15_000);
  }
}

test("A missing panel before the arrow key cannot confirm a repair", async () => {
  const result = await inspect(tabs("exit").replace('id="first"', ""), {}, "exit", tabs("broken"));
  expect(result.actionReview?.status).toBe("incomplete");
  expect(result.actionReview?.checks.some(c => c.outcome === "fixed")).toBe(false);
}, 15_000);

for (const n of [2, 5, 20]) {
  test(`Combobox expansion can follow the list by ${n} frames`, async () => {
    const result = await inspect(options("fixed").replace('field.setAttribute("aria-expanded","true");',
      `frames(${n}, () => field.setAttribute("aria-expanded","true"));`), {}, "fixed", options("broken"));
    expect(result.actionReview?.checks).toContainEqual(expect.objectContaining({
      action: "Click syncs combobox expanded state", outcome: "fixed",
    }));
    expect(result.violations).toEqual([]);
  }, 15_000);
}

for (const [name, html] of [
  ["aria-owns", options("broken").replace("aria-controls", "aria-owns")],
  ["multiple IDs", options("broken").replaceAll('aria-controls="choices"', 'aria-controls="description choices"')],
  ["group", '<div role="group">' + options("broken").replaceAll('aria-controls="choices"', "") + "</div>"],
] as const) {
  test(`A combobox linked by ${name} must announce the visible list`, async () => {
    const result = await inspect(html);
    expect(result.violations.filter(v => v.measured.listboxVisible).map(v => v.target.selector)).toEqual(["#field"]);
  });
}

test("A combobox that opens its list on a later frame must still report expansion", async () => {
  const result = await inspect(options("broken") + `<script>
    const openList = start.onclick;
    start.onclick = () => frames(2, openList);
  </script>`);
  expect(result.violations.filter(v => v.measured.listboxVisible)).toHaveLength(1);
});

test("Ambiguous combobox groups cannot link an unrelated input to a list", async () => {
  const result = await inspect('<div role="group"><input role="combobox" aria-label="Other">' +
    options("broken").replaceAll('aria-controls="choices"', "") + "</div>");
  expect(result.violations.filter(v => v.measured.listboxVisible)).toEqual([]);
});

const downstream = `<div id="rest"><div role="tablist">
  <button role="tab" aria-selected="true">Alpha</button>
  <button role="tab" aria-selected="false">Beta</button>
</div></div>`;

for (const close of ["Escape", "trigger", "neither"]) {
  test(`Tap cleanup with a long timer when ${close} closes the list`, async () => {
    const result = await inspect(listbox("fixed") + downstream + `<script>
      const openList = () => {
        choices.hidden = false;
        rest.inert = true;
        start.setAttribute("aria-expanded", "true");
        choices.focus();
        setTimeout(() => {}, 2000);
      };
      const dismiss = choices.onkeydown;
      function closeList() { dismiss({ key: "Escape" }); rest.inert = false; }
      start.onclick = () => {
        if (choices.hidden) openList();
        else if (mode === "trigger") closeList();
      };
      choices.onkeydown = e => {
        if (e.key === "Escape" && (!touch || mode === "Escape")) closeList();
      };
    </script>`, { ...phone, ...fullPage }, close);
    if (close === "neither") {
      expect(result.partial).toBe(true);
      expect(result.partialReasons).toContain("listbox-touch-cleanup-incomplete");
    } else {
      expect(result.partialReasons ?? []).toEqual([]);
      expect(result.violations.filter(v => v.code === "KEYBOARD_NAV_BROKEN" && v.target.role === "tab")).toHaveLength(2);
    }
  }, 15_000);
}

test("A nearby static listbox does not mask a missed tap", async () => {
  const result = await inspect(listbox("broken") + '<div role="listbox"><div role="option">Other</div></div>', phone);
  expect(result.violations.filter(v => v.measured.touchClosed)).toHaveLength(1);
});

test("A small phone budget reports an untested tap", async () => {
  const result = await inspect(listbox("broken"), { ...phone, timeoutBudgetMs: 1500 });
  expect(result.partial).toBe(true);
  expect(result.partialReasons).toContain("budget-exhausted");
});

test("A tap can open its list after 20 frames", async () => {
  const result = await inspect(listbox("deferred").replace("setTimeout(start.onclick, 420)", "frames(20, start.onclick)"),
    phone, "deferred", listbox("broken"));
  expect(result.actionReview?.checks).toContainEqual(expect.objectContaining({
    action: "Touch opens listbox", outcome: "fixed",
  }));
  expect(result.violations).toEqual([]);
}, 15_000);

test("A tap waits for the listbox entrance animation before judging a closed list", async () => {
  const html = listbox("fixed") + `<script>
    const openList = start.onclick;
    start.onclick = () => {
      if (!touch) return openList();
      choices.hidden = false;
      choices.animate([{opacity:0}, {opacity:0}], 550).finished.then(openList);
    };
  </script>`;
  const result = await inspect(html, phone, "fixed", listbox("broken"));
  expect(result.actionReview?.checks).toContainEqual(expect.objectContaining({
    action: "Touch opens listbox", outcome: "fixed",
  }));
  expect(result.violations).toEqual([]);
}, 15_000);

test("Cleanup restores the page even when the expanded list never becomes visible", async () => {
  const html = listbox("fixed") + downstream + `<script>
    const openList = start.onclick;
    start.onclick = () => {
      if (!touch) return openList();
      rest.inert = true;
      start.setAttribute("aria-expanded", "true");
      setTimeout(() => {}, 2000);
    };
    document.addEventListener("keydown", e => {
      if (touch && e.key === "Escape") {
        rest.inert = false;
        start.setAttribute("aria-expanded", "false");
      }
    });
  </script>`;
  const result = await inspect(html, { ...phone, ...fullPage }, "fixed");
  expect(result.partial).toBe(false);
  expect(result.violations.filter(v => v.code === "KEYBOARD_NAV_BROKEN" && v.target.role === "tab")).toHaveLength(2);
}, 15_000);

function disabledButton(content: string, role = "switch") {
  return `<button type="button" id="start" role="${role}" aria-disabled="true" aria-checked="false"
    onclick="this.setAttribute('aria-checked','true')">${content}</button>`;
}

for (const [name, html, role] of [
  ["span", disabledButton("<span>Alerts</span>"), "switch"],
  ["svg", disabledButton('<svg width="48" height="42"><rect width="48" height="42"/></svg>', "checkbox"), "checkbox"],
  ["below viewport", '<div style="height:1200px"></div>' + disabledButton("Alerts"), "switch"],
  ["shadow root", `<div id="host"></div><script>host.attachShadow({mode:"open"}).innerHTML =
    ${JSON.stringify(disabledButton("Alerts"))};</script>`, "switch"],
  ...["checkbox", "radio"].map(role => [`native ${role}`,
    `<input type="${role}" id="start" aria-label="Alerts" aria-disabled="true">`, role] as const),
] as const) {
  test(`Disabled toggle detects a checked state change with ${name}`, async () => {
    const result = await inspect(html, fullPage);
    expect(result.violations.filter(v => v.measured.disabledChanged).map(v => v.target.role)).toEqual([role]);
  });
}

test("A nested interactive child is not a safe disabled toggle target", async () => {
  const result = await inspect(`<div id="start" role="checkbox" aria-disabled="true" aria-checked="false"
    onclick="this.setAttribute('aria-checked','true')"><button style="width:100%">Inner</button></div>`);
  expect(result.violations.filter(v => v.measured.disabledChanged)).toEqual([]);
});

for (const n of [12, 20]) {
  test(`A disabled control can restore its checked state after ${n} frames`, async () => {
    const result = await inspect(toggle("restore").replace("setTimeout(() => start.checked = false, 320)",
      `frames(${n}, () => start.checked = false)`), {}, "restore", toggle("broken"));
    expect(result.actionReview?.checks).toContainEqual(expect.objectContaining({
      action: "Click preserves disabled state", outcome: "fixed",
    }));
    expect(result.violations).toEqual([]);
  }, 15_000);
}

test("A disabled toggle that blocks subsequent actions leaves the run incomplete", async () => {
  const result = await inspect(disabledButton("Alerts").replace("this.setAttribute", "rest.inert = true; this.setAttribute") + downstream, fullPage);
  expect(result.partial).toBe(true);
  expect(result.partialReasons).toContain("overlay-cleanup-incomplete");
  expect(result.violations.filter(v => v.measured.disabledChanged).map(v => [v.code, v.measured.disabledChanged]))
    .toEqual([["INVALID_ARIA_STATE", 1]]);
});

test("A disabled toggle that blocks subsequent actions also reports an unfinished update", async () => {
  const html = disabledButton("Alerts").replace("this.setAttribute", "rest.inert = true; setTimeout(() => {}, 1500); this.setAttribute");
  const result = await inspect(html + downstream, fullPage);
  expect(result.partial).toBe(true);
  expect(result.partialReasons).toContain("disabled-toggle-incomplete");
  expect(result.partialReasons).toContain("overlay-cleanup-incomplete");
  expect(result.violations.filter(v => v.measured.disabledChanged)).toEqual([]);
});

for (const [name, labelled, effect] of [
  ["keeps its ID", false, 'first.outerHTML = \'<div role="tabpanel" id="first">Alpha</div>\''],
  ["loses its label", true, 'first.outerHTML = \'<div role="tabpanel" id="first">Alpha</div>\''],
  ["changes its ID and controls", true, `first.outerHTML = '<div role="tabpanel" id="other" aria-labelledby="start">Alpha</div>';
    start.setAttribute("aria-controls", "other")`],
] as const) {
  test(`An exposed replacement panel that ${name} still fails the original check`, async () => {
    const html = onArrow(effect);
    const result = await inspect(labelled ? html.replace('id="first">Alpha', 'id="first" aria-labelledby="start">Alpha') : html,
      {}, "exit", tabs("broken"));
    expect(result.actionReview?.checks).toContainEqual(expect.objectContaining({
      action: "Arrow hides inactive tabpanel", outcome: "remaining",
    }));
    expect(result.violations.filter(v => v.measured.inactivePanelExposed)).toHaveLength(1);
    expect(result.partial).toBe(false);
  }, 15_000);
}

test("An exposed replacement panel with a new React useId value is still detectable", async () => {
  const html = onArrow(`document.getElementById(":r0:").outerHTML = '<div role="tabpanel" id=":r1:">Alpha</div>';
    start.setAttribute("aria-controls", ":r1:")`).replaceAll('"first"', '":r0:"');
  const result = await inspect(html, {}, "exit");
  expect(result.violations.map(v => [v.code, v.measured.inactivePanelExposed])).toEqual([["INVALID_ARIA_STATE", 1]]);
  expect(result.partial).toBe(false);
});

for (const [name, effect] of [
  ["labelled by the active tab", `first.outerHTML = '<div role="tabpanel" id="first" aria-labelledby="next">Beta</div>'`],
  ["without an ID or label", `first.outerHTML = '<div role="tabpanel">Alpha</div>'`],
  ["with a new ID and stale controls", `first.outerHTML = '<div role="tabpanel" id="other">Alpha</div>'`],
  ["with an unknown label", `first.outerHTML = '<div role="tabpanel" aria-labelledby="unknown">Alpha</div>'`],
  ["under another parent", `first.remove();
    document.body.insertAdjacentHTML("beforeend", '<div role="tabpanel">Alpha</div>')`],
  ["with no remaining link", `first.outerHTML = '<div role="tabpanel" id="other">Alpha</div>';
    start.removeAttribute("aria-controls")`],
  ["with two possible matches", `first.outerHTML = '<div role="tabpanel" id="first">Alpha</div>' +
    '<div role="tabpanel" aria-labelledby="start">Alpha</div>'`],
] as const) {
  for (const browser of browsers) {
    test(`${browser} cannot confirm a repair for a replacement panel ${name}`, async () => {
      const html = onArrow(effect);
      const standalone = await inspect(html, { browser }, "exit");
      expect(standalone.violations).toEqual([]);
      expect(standalone.partial).toBe(false);
      const review = await inspect(html, { browser }, "exit", tabs("broken"));
      expect(review.actionReview?.status).toBe("incomplete");
      expect(review.actionReview?.checks.some(c => c.outcome === "fixed")).toBe(false);
    }, 15_000);
  }
}

for (const browser of browsers) {
  test(`${browser} confirms panel removal alongside an unrelated tablist`, async () => {
    const html = onArrow("first.remove()") + `<div role="tablist">
      <button role="tab" aria-selected="true" aria-controls="other">Other</button></div>
      <div role="tabpanel" id="other">Other panel</div>`;
    const result = await inspect(html, { browser }, "exit", tabs("broken"));
    expect(result.violations).toEqual([]);
    expect(result.partial).toBe(false);
    expect(result.actionReview?.checks).toContainEqual(expect.objectContaining({
      action: "Arrow hides inactive tabpanel", outcome: "fixed",
    }));
  }, 15_000);
}

test("A replacement panel with the same label still represents its inactive tab", async () => {
  const result = await inspect(onArrow(`first.outerHTML =
    '<span role="tabpanel" id="first" aria-labelledby="start"></span>'`)
    .replace('id="first">Alpha', 'id="first" aria-labelledby="start">Alpha'), {}, "exit");
  expect(result.violations.filter(v => v.measured.inactivePanelExposed)).toHaveLength(1);
});

test("An unrelated replacement cannot hide a connected panel that lost its ID", async () => {
  const result = await inspect(onArrow(`const original = first;
    original.removeAttribute("id");
    original.insertAdjacentHTML("afterend", '<div role="tabpanel" id="first" hidden></div>')`), {}, "exit");
  expect(result.violations.filter(v => v.measured.inactivePanelExposed)).toHaveLength(1);
});
