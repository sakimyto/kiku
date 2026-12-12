import { afterAll, expect, test } from "bun:test";
import { KikuOracleEngine } from "../src/oracle.ts";

const engine = new KikuOracleEngine();
afterAll(() => engine.close());

// A responsive toggle has no popup type and mounts its controlled element on demand.
type Fault = "entry" | "backward" | "forward" | "escape" | "none";
function drawer(fault: Fault, attributes = 'role="dialog" aria-modal="true"') {
  return `<!doctype html><html lang="en"><title>Navigation</title>
    <style>
      body { color: #111; background: white }
      button, summary { min-width: 80px; min-height: 48px }
      #panel { position: fixed; inset: 64px 0 0; background: white }
      @media (min-width: 800px) { #open { display: none } }
    </style>
    <header><button id="open" aria-controls="panel" aria-expanded="false">Explore</button></header>
    <main><button>Outside</button></main>
    <template>
      <nav id="panel" ${attributes}>
        <details><summary>First</summary><a href="/">Link</a></details>
        <details><summary>Last</summary></details>
      </nav>
    </template>
    <script>
      const trigger = document.querySelector('#open');
      trigger.onclick = () => {
        const panel = document.querySelector('template').content.firstElementChild.cloneNode(true);
        trigger.after(panel);
        trigger.setAttribute('aria-expanded', 'true');
        const [first, last] = panel.querySelectorAll('summary');
        const fault = '${fault}';
        if (fault !== 'entry') first.focus();
        document.onkeydown = e => {
          if (e.key === 'Escape' && fault !== 'escape') {
            document.onkeydown = null;
            panel.remove();
            trigger.setAttribute('aria-expanded', 'false');
            trigger.focus();
          }
          if (e.key !== 'Tab') return;
          const boundary = e.shiftKey ? first : last;
          if (document.activeElement !== boundary || fault === (e.shiftKey ? 'backward' : 'forward')) return;
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        };
      };
    </script></html>`;
}

async function run(html: string, targeted = true) {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () =>
    new Response(html, { headers: { "content-type": "text/html" } }) });
  try {
    const result = await engine.verify({
      url: server.url.origin, timeoutBudgetMs: 4000,
      ...(targeted ? { targetSelector: "#open", viewports: ["375x812"] } : {}),
    });
    expect(result.partialReasons).toBeUndefined();
    expect(result.summary.widgetsDiscovered).toBeGreaterThan(0);
    expect(result.summary.statesExplored).toBeGreaterThan(0);
    return result.violations;
  } finally {
    server.stop(true);
  }
}

test("a mobile-only modal mounted after discovery must receive focus", async () => {
  const failures = await run(drawer("entry"), false);
  expect(failures.find(v => v.code === "FOCUS_NOT_MOVED_IN")).toMatchObject({
    viewport: "375x812", target: { selector: "#panel", role: "dialog" },
  });
});

for (const direction of ["backward", "forward"] as const) {
  test(`a controlled modal with only summaries traps ${direction} navigation`, async () => {
    const failures = await run(drawer(direction));
    expect(failures.filter(v => v.code === "FOCUS_TRAP_ESCAPE").map(v => v.measured.direction)).toEqual([direction]);
  });
}

test("Escape reports the actual modal role and a working drawer stays clean", async () => {
  expect((await run(drawer("escape"))).find(v => v.code === "ESCAPE_NOT_CLOSED")?.target.role).toBe("dialog");
  expect(await run(drawer("none"))).toEqual([]);
});

test("a non-modal dialog or an unrelated modal does not impose a focus trap", async () => {
  expect(await run(drawer("backward", 'role="dialog" aria-modal="false"'))).toEqual([]);
  const other = '<div role="dialog" aria-modal="true" data-state="open">Other</div>';
  for (const page of [drawer("entry", 'aria-label="Links"'), drawer("none")]) {
    expect(await run(page.replace("</main>", other + "</main>"))).toEqual([]);
  }
});
