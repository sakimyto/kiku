import { describe } from "bun:test";
import { browsers, overlayChecks } from "./overlay-page.ts";

for (const browser of browsers) {
  const { check } = overlayChecks(browser);

  describe(`${browser}: a close within three frames is not late`, () => {
    check("the first of two timers due together cancels the second",
      { escape: "setTimeout(() => { clearTimeout(id); shut(); }, 20); const id = setTimeout(() => { panel.hidden = false; }, 20);" }, []);
    check("a close after 200 ms without feedback is reported",
      { escape: "setTimeout(shut, 200);" }, ["ESCAPE_NOT_CLOSED"]);
  });
}
