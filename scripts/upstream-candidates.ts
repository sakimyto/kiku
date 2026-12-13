// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";

// Maintainer-authored probe ideas indexed by upstream PR, not measured results.
const lines = readFileSync(new URL("../fixtures/headlessui/candidates.tsv", import.meta.url), "utf8")
  .trimEnd()
  .split(/\r?\n/);
if (lines.shift() !== "pr\tversion\tcontrol\taction\tprobe") throw new Error("Invalid candidate header");
export const candidates = lines.map((line) => {
  const [id, version, control, actions, probe, extra] = line.split("\t");
  if (
    !id ||
    !/^[1-9]\d*$/.test(id) ||
    !version ||
    !/^\d+\.\d+\.\d+$/.test(version) ||
    !control ||
    !actions ||
    !probe ||
    extra !== undefined
  )
    throw new Error("Invalid candidate");
  return { pr: Number(id), version, control, actions: actions.split(","), probe };
});
if (candidates.length < 100 || new Set(candidates.map((row) => row.pr)).size !== candidates.length)
  throw new Error("Missing or duplicate upstream candidate");
