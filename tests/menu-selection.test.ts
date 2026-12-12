import { expect, test } from "bun:test";

function fixture(mode: string, differentStart: boolean) {
  return `<!doctype html><button id="open" aria-haspopup="menu" aria-controls="items">Show</button>
    <div id="items" role="menu" hidden>
      <button role="menuitemcheckbox" aria-checked="true">Alpha</button>
      <button role="menuitemcheckbox" aria-checked="false">Beta</button>
      <button role="menuitemcheckbox" aria-checked="${differentStart}">Gamma</button>
    </div>
    <script>
    const trigger = document.querySelector('#open'), menu = document.querySelector('#items');
    const [alpha, beta] = menu.children;
    let settling = false;
    trigger.onclick = () => {
      menu.hidden = false; alpha.focus();
      if (settling) setTimeout(() => beta.setAttribute('aria-checked','true'), 150);
    };
    beta.onclick = () => {
      beta.setAttribute('aria-checked','true');
      if ('${mode}' === 'write') fetch('/save', {method:'POST'}).catch(() => {});
    };
    menu.onkeydown = e => {
      if (e.key === 'ArrowDown') { beta.focus(); return; }
      if (!['Escape','Tab'].includes(e.key)) return;
      e.preventDefault();
      menu.hidden = true; trigger.focus();
      if ('${mode}' === 'reset' || (e.key === 'Escape' && '${mode}' === 'lost'))
        beta.setAttribute('aria-checked','false');
      if (e.key === 'Escape' && '${mode}' === 'changed') beta.textContent = 'Delta';
      if (e.key === 'Escape' && '${mode}' === 'settling') {
        settling = true; beta.setAttribute('aria-checked','false');
      }
    };
    if ('${mode}' === 'duplicate') beta.textContent = 'Alpha';
    </script>`;
}

test("CLI distinguishes Escape-specific loss, retention and inconclusive controls", async () => {
  let writes = 0;
  let mismatchVisits = 0;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
    if (req.method !== "GET") writes++;
    const mode = new URL(req.url).pathname.slice(1);
    return new Response(fixture(mode, mode === "mismatch" && ++mismatchVisits === 2), { headers: { "Content-Type": "text/html" } });
  }});
  try {
    for (const [mode, verdict, code, reason] of [
      ["lost", "lost", 1], ["keep", "retained", 0], ["reset", "inconclusive", 2, "tab-reset-selection"],
      ["duplicate", "inconclusive", 2, "ambiguous-item-names"], ["changed", "inconclusive", 2, "items-changed"],
      ["write", "inconclusive", 2, "blocked-request"], ["settling", "inconclusive", 2, "selection-changing-on-reopen"],
      ["mismatch", "inconclusive", 2, "starting-state-differs"], ["budget", "inconclusive", 2, "budget-exhausted"],
      ["missing", "inconclusive", 2, "budget-exhausted"],
    ] as const) {
      const args = [process.execPath, "src/cli.ts", "probe-menu", new URL(mode, server.url).href, "--target", mode === "missing" ? "#absent" : "#open"];
      if (mode === "budget") args.push("--budget", "1");
      if (mode === "missing") args.push("--budget", "700");
      const proc = Bun.spawn(args, {
        stdout: "pipe", stderr: "pipe",
      });
      const [output, err, exit] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      expect(err).toBe("");
      expect(exit).toBe(code);
      const result = JSON.parse(output);
      expect(result.verdict).toBe(verdict);
      expect(result.reason).toBe(reason);
      if (mode === "lost") expect(result.lost).toEqual(["Beta"]);
    }
    expect(writes).toBe(0);
  } finally {
    server.stop(true);
  }
}, 60_000);
