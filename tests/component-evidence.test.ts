import { expect, test } from "bun:test";
import { join } from "node:path";
import { catalog } from "../design-system/patterns.ts";
import { aggregate, componentReport, type ComponentCase } from "../scripts/component-evidence.ts";

const title = "[beta] UI interaction";
const body = `### What happened? / 判定

Missed issue / 見逃し

### Control / 部品

Menu / メニュー

### Interaction / 操作

Tab

### When did the panel appear? / 表示のタイミング

On activation / 操作と同時

### Before posting / 公開前の確認

- [X] I agree to publish these choices and my GitHub username. Maintainers may use the scenario in regression tests. / 投稿者名と選択内容の公開、検査改善のための事例利用に同意します。
- [X] I included no identifying details, URLs, source, logs, images or secrets. / 個人や案件を特定できる情報、URL、コード、ログ、画像、秘密情報を含めていません。`;

const cases: ComponentCase[] = [
  { id: "split-button", actions: ["Tab"], test: "popover" },
  { id: "action-menu", actions: ["Tab"], test: "action" },
  { id: "context-menu", actions: ["Escape"], test: "context" },
  { id: "fields", actions: ["Tab"], test: "email" },
];

test("triage counts consented choices and keeps timing, outcome and exact actions distinct", () => {
  const issues = [
    { title, body, author: "PRIVATE" },
    { title, body: body.replaceAll("[X]", "[x]").replaceAll("\n", "\r\n") + "\r\n" },
    { title, body: body.replace("On activation / 操作と同時", "After a delay / 操作から少し後") },
    { title, body: body.replace("Missed issue / 見逃し", "False alarm / 誤検出") },
    { title, body: body.replace("\nTab\n", "\nShift+Tab\n") },
    { title, body: body.replace("Menu / メニュー", "Other or unknown / その他・不明") },
  ];
  const result = aggregate(issues, cases);
  expect(result).toEqual(aggregate([...issues].reverse(), cases));
  expect(result.accepted).toBe(6);
  expect(result.groups).toHaveLength(5);
  expect(result.groups[0]).toMatchObject({
    count: 2,
    widget: "Menu",
    action: "Tab",
    related: ["action-menu", "context-menu"],
    exercised: ["action-menu"],
  });
  expect(result.groups.find((g) => g.action === "Shift+Tab")?.exercised).toEqual([]);
  expect(result.groups.find((g) => g.widget === "Other or unknown")?.related).toEqual([]);
  expect(JSON.stringify(result)).not.toContain("PRIVATE");
});

test("reject edited titles, duplicate fields, untrusted text, PRs and incomplete consent without echoing them", () => {
  const invalid = [
    { title: title + " PRIVATE", body },
    { title, body, pull_request: {} },
    null,
    { body: 1, title },
    ...[
      body + "\nPRIVATE",
      body + "\n\n" + body,
      body.replace("[X]", "[ ]"),
      body.replace("- [X] I included", "- [ ] I included"),
      body.split("- [X] I included")[0],
      body.replace("Menu / メニュー", "PRIVATE"),
      body.replace("Tab\n", "Tab\nPRIVATE\n"),
      body.replace("Control / 部品", "Interaction / 操作"),
    ].map((body) => ({ title, body })),
  ];
  expect(aggregate(invalid, cases)).toEqual({ accepted: 0, rejected: invalid.length, groups: [] });
});

test("missing or duplicated browser cases cannot produce a successful report", () => {
  const complete: ComponentCase[] = catalog().map(({ id }) => ({ id, actions: ["display"], test: id }));
  complete[0]!.actions = ["click"];
  const report = componentReport(complete);
  expect(report.totals).toEqual({ components: complete.length, interaction: 1, displayOnly: complete.length - 1 });
  expect(report.reports).toBeUndefined();
  expect(() => componentReport(complete.slice(1))).toThrow();
  expect(() => componentReport([complete[1]!, ...complete.slice(1)])).toThrow();
  expect(() => componentReport([{ ...complete[0]!, id: "unknown" }, ...complete.slice(1)])).toThrow();
});

test("the CLI fails closed on malformed input without leaking the input", () => {
  for (const input of ["PRIVATE", '{"PRIVATE":1}']) {
    const result = Bun.spawnSync(
      [process.execPath, "--no-env-file", join(import.meta.dir, "../scripts/component-evidence.ts"), "--issues"],
      {
        stdin: Buffer.from(input),
        stdout: "pipe",
        stderr: "pipe",
      }
    );
    expect(result.exitCode).toBe(1);
    expect(result.stdout.length).toBe(0);
    expect(result.stderr.toString()).toContain("JSON array");
    expect(result.stderr.toString()).not.toContain("PRIVATE");
  }
});

test("turn only consented categories into test plans with independent evidence", () => {
  const result = aggregate([
    {title,body, author:"PRIVATE"},
    {title,body:body.replace("Missed issue / 見逃し", "Marked fixed while still broken / 未修正なのに解消と判定")},
    {title,body:body.replace("Menu / メニュー","Combobox / 入力候補").replace("\nTab\n","\nEnd\n")},
    {title,body:body.replace("Menu / メニュー","Tabs / タブ").replace("[X]","[ ]")},
  ], cases);
  expect(result.accepted).toBe(3);
  const plans = result.groups.map(g=>g.regression);
  expect(plans.filter(p=>p.candidates.some(c=>c.pr===1673))).toHaveLength(2);
  expect(plans.find(p=>p.priority==="stop")?.checks).toContain("same failure after cosmetic edit");
  expect(plans.find(p=>p.candidates.some(c=>c.pr===3798))?.checks).toContain("clean repaired control");
  expect(JSON.stringify(plans)).not.toContain("PRIVATE");
  expect(JSON.stringify(plans)).not.toContain("2145");
});
