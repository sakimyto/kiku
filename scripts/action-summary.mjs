// SPDX-License-Identifier: MIT
// Page content is untrusted. Only short, single-line labels and simple IDs
// enter Markdown. Route URLs, text, hints and complex selectors stay in SARIF.
export function skippedTouchSummary(options = {}) {
  const count = options?.skippedTouchModalCount;
  if (!Number.isSafeInteger(count) || count <= 0) return "";
  return count + " touch scroll " + (count === 1 ? "check" : "checks") + " skipped.\n";
}

export function actionSummary(review, options = {}) {
  const outcomes = ["missing", "newlyIntroduced", "firstFailure", "remaining", "fixed", "passed", "firstPass"];
  if (!["compared", "incomplete"].includes(review?.status) || !Array.isArray(review.checks) ||
      (review.status === "compared" && !review.checks.length)) {
    throw new Error("Missing action comparison. Use a kiku build that supports action review.");
  }
  const rows = review.checks;
  const count = new Map(outcomes.map(name => [name, 0]));
  for (const row of rows) {
    if (!count.has(row.outcome)) throw new Error("Unknown action result");
    count.set(row.outcome, count.get(row.outcome) + 1);
  }
  const lines = ["", "#### Keyboard checks · " + review.status, ""];
  const skipped = skippedTouchSummary(options);
  if (skipped) lines.push(skipped);
  if (review.status === "incomplete") {
    const reason = /^[a-z-]{1,48}$/.test(review.reason) ? review.reason : "insufficient-evidence";
    lines.push("No repair verified (" + reason + ").", "");
  }
  if (!rows.length) return lines.join("\n");
  lines.push([...count].filter(([, n]) => n).map(([name, n]) => n + " " + name).join(" · "), "",
    "| Result | Action | Target | Viewport |", "| --- | --- | --- | --- |");
  const visible = rows.slice().sort((a, b) => outcomes.indexOf(a.outcome) - outcomes.indexOf(b.outcome)).slice(0, 20);
  for (const row of visible) {
    const action = /^[A-Za-z+ ]{1,64}$/.test(row.action) ? row.action : "Check";
    const viewport = /^\d{1,5}x\d{1,5}$/.test(row.viewport) ? row.viewport : "unknown";
    const id = /^[a-f0-9]{64}$/.test(row.id) ? row.id.slice(0, 12) : "unknown";
    const target = typeof row.target === "string" && /^#[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(row.target) ? row.target : id;
    lines.push("| " + row.outcome + " | " + action + " | `" + target + "` | " + viewport + " |");
  }
  if (rows.length > visible.length) lines.push("", (rows.length - visible.length) + " more checks in SARIF.");
  return lines.join("\n") + "\n";
}
