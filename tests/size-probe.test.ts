import { expect, test } from "bun:test";

function fixture(mode: string) {
  if (mode === "navigate") return '<button onclick="location.href=\'/fixed\'">Leave</button><section></section>';
  const tab = mode.startsWith("tab");
  const button = `<button type="button" ${tab ? 'role="tab" aria-selected="false"' : ''}>Open</button>`;
  const outside = tab || mode === "unrelated";
  return `<!doctype html><style>section { width: 180px; height: 100px; }</style>
    ${outside ? button : ""}
    <section ${tab ? "hidden" : ""}>${outside ? "" : button}<p role="status"></p></section>
    ${mode === "duplicate" ? "<section></section>" : ""}
    <script>
    const button = document.querySelector("button"), box = document.querySelector("section");
    if (${JSON.stringify(mode)} === "toggle") button.setAttribute("aria-pressed", "false");
    button.onclick = () => {
      const mode = ${JSON.stringify(mode)};
      if (mode === "noop") return;
      if (mode === "toggle") return button.setAttribute("aria-pressed", "true");
      if (mode === "transient") {
        setTimeout(() => box.style.height = "130px", 125);
        setTimeout(() => box.style.height = "100px", 375);
      }
      if (mode.startsWith("tab")) {
        history.replaceState(null, "", "#panel");
        button.setAttribute("aria-selected", "true");
        box.style.height = mode.slice(3) + "px";
        box.hidden = false;
        return;
      }
      if (mode === "write") fetch("/save", { method: "POST" }).catch(() => {});
      if (mode === "gone") return box.remove();
      if (mode === "replace") return box.replaceWith(box.cloneNode(true));
      if (mode === "resize") box.style.height = "125px";
      if (mode === "wider") box.style.width = "181px";
      if (mode === "late") setTimeout(() => box.style.height = "130px", 200);
      if (mode === "reset") setTimeout(() => box.querySelector("p").textContent = "", 200);
      if (mode === "delayed") return setTimeout(() => box.querySelector("p").textContent = "Ready", 120);
      box.querySelector("p").textContent = "Private notification";
    };
    </script>`;
}

test("probe-size only decides on a confirmed interaction and stable measurements", async () => {
  let writes = 0;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
    if (req.method !== "GET") writes++;
    return new Response(fixture(new URL(req.url).pathname.slice(1)), { headers: { "Content-Type": "text/html" } });
  } });
  try {
    const cases = [
      ["resize", "violated", 1], ["wider", "violated", 1], ["fixed", "met", 0], ["delayed", "met", 0], ["toggle", "met", 0],
      ["tab239", "violated", 1], ["tab240", "met", 0], ["tab241", "met", 0],
      ...["transient", "unrelated", "write", "late", "reset", "noop", "duplicate", "gone", "replace", "navigate", "budget"].map(
        mode => [mode, "inconclusive", 2] as const),
    ] as const;
    for (const [mode, verdict, code] of cases) {
      const args = [process.execPath, "src/cli.ts", "probe-size", new URL(mode, server.url).href, "--target", "button",
        "--observe", "section", "--viewport", "320x900", "--budget", mode === "budget" ? "1" : "3000"];
      if (mode.startsWith("tab")) args.push("--min-height", "240");
      const proc = Bun.spawn(args, { stdout: "pipe", stderr: "pipe" });
      const [output, err, exit] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      expect(err, mode).toBe("");
      expect(exit, mode).toBe(code);
      const result = JSON.parse(output);
      expect(result.verdict, mode).toBe(verdict);
      expect(output).not.toContain("Private notification");
      if (mode === "resize") {
        expect(result.before).toEqual({ width: 180, height: 100 });
        expect(result.after).toEqual({ width: 180, height: 125 });
      }
      if (mode === "tab239") {
        expect(result.before).toBeNull();
        expect(result.after.height).toBe(239);
        expect(result.minHeight).toBe(240);
      }
      if (mode === "write") expect(result.reason).toBe("blocked-request");
    }
    expect(writes).toBe(0);
  } finally { server.stop(true); }
}, 75_000);
