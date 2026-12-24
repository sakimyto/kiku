import { beforeAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { COMPLIANCE_CLAUSE_MAP } from "../src/compliance.ts";
import { VIOLATION_TO_INVARIANT } from "../src/types.ts";

const cwd = join(import.meta.dir, "..");
const form = Bun.YAML.parse(readFileSync(join(cwd, ".github/ISSUE_TEMPLATE/beta.yml"), "utf8")) as {
  title: string;
  body: { type: string; id: keyof typeof ids; attributes: { label: string; options: string[] } }[];
};
const ids = {
  outcome: ["missed", "false-alarm", "false-fixed", "incomplete", "confirmed"],
  widget: ["modal", "menu", "combobox", "tabs", "listbox", "tooltip", "disclosure", "tree", "field", "switch", "button", "table", "other"],
  action: ["click", "tab", "shift-tab", "escape", "arrows", "home", "end", "enter", "space", "type", "hover", "scroll", "other"],
  timing: ["initial", "activation", "delayed", "unknown"],
};
const fields = form.body.filter(field => field.type === "dropdown");
const formUrl = "https://github.com/sakimyto/kiku/issues/new?template=beta.yml";
const draft = ["draft", "--outcome", "missed", "--code", "FOCUS_TRAP_ESCAPE"];

beforeAll(() => {
  if (!existsSync(join(cwd, "dist/cli.js"))) {
    const build = spawnSync("bun", ["run", "build"], { cwd, encoding: "utf8" });
    expect(build.status, build.stderr).toBe(0);
  }
}, 30000);

function feedback(...args: string[]) {
  return spawnSync("node", ["dist/cli.js", "feedback", ...args], { cwd, encoding: "utf8", timeout: 10000 });
}

test("the built CLI offers every beta form choice, with no report data in the link or side effects", () => {
  expect(Object.keys(ids)).toEqual(fields.map(field => field.id));
  const help = feedback("draft", "--help");
  expect(help.status, help.stderr).toBe(0);
  expect(help.stdout).toContain("kiku feedback draft --outcome");
  for (const { id, attributes } of fields) {
    expect(attributes.options).toHaveLength(ids[id].length);
    expect(help.stdout.split("\n").map(line => line.trim())).toContain(`--${id === "widget" ? "control" : id} ${ids[id].join("|")}`);
  }
  const observations = ids.widget.map((widget, i) => [
    "--outcome", ids.outcome[i % ids.outcome.length]!, "--control", widget,
    "--action", ids.action[i]!, "--timing", ids.timing[i % ids.timing.length]!,
  ]);
  const defaults: Record<string, string[]> = {
    FOCUS_TRAP_ESCAPE: ["modal", "tab", "activation"],
    FOCUS_NOT_MOVED_IN: ["modal", "click", "activation"],
    ESCAPE_NOT_CLOSED: ["modal", "escape", "activation"],
    NESTED_ESCAPE_CLOSED_PARENT: ["modal", "escape", "activation"],
    FOCUS_NOT_RESTORED: ["modal", "escape", "activation"],
    KEYBOARD_NAV_BROKEN: ["menu", "arrows", "activation"],
    ANCESTOR_CLIPPING: ["menu", "click", "activation"],
    VIEWPORT_CLIPPING: ["menu", "click", "activation"],
    OVERLAY_OCCLUDED: ["modal", "click", "activation"],
    FOCUS_OBSCURED: ["button", "tab", "initial"],
    FOCUS_RING_INVISIBLE: ["button", "tab", "initial"],
  };
  const codes = Object.keys({ ...VIOLATION_TO_INVARIANT, ...COMPLIANCE_CLAUSE_MAP, ...defaults });
  const unmapped = codes.filter(code => !defaults[code]);
  expect(unmapped).toContain("MISSING_ACCESSIBLE_NAME");
  expect(unmapped).toContain("COLOR_ROLE_MISUSE");
  const cases = [...observations, ...codes.map(code => ["--outcome", "confirmed", "--code", code])];

  // Load the built CLI once, then fail even if a draft catches an attempted write or connection.
  const batch = spawnSync("node", ["--input-type=module", "-e", `
    import { runCli } from "./dist/cli.js";
    import "./dist/ofp.js";
    import fs from "node:fs";
    import net from "node:net";
    import { syncBuiltinESMExports } from "node:module";
    const deny = () => { process.exit(90); };
    globalThis.fetch = net.Socket.prototype.connect = deny;
    for (const key of ["writeFile", "appendFile", "mkdir", "rename", "unlink", "rm", "open"]) {
      fs[key] = fs[key + "Sync"] = fs.promises[key] = deny;
    }
    fs.createWriteStream = deny;
    syncBuiltinESMExports();
    for (const args of JSON.parse(process.argv[1])) {
      if (await runCli(["feedback", "draft", ...args]) !== 0) process.exit(2);
    }
  `, JSON.stringify(cases)], { cwd, encoding: "utf8", timeout: 10000 });
  expect(batch.status, batch.stderr).toBe(0);
  expect(batch.stderr).toBe("");
  const lines = batch.stdout.trimEnd().split("\n");
  expect(lines).toHaveLength(cases.length);
  for (const [i, args] of cases.entries()) {
    const report = JSON.parse(lines[i]!);
    const code = codes[i - observations.length];
    const selected = fields.map(({ id, attributes }) => {
      const choice = report.selections[id];
      const index = ids[id].indexOf(choice.id);
      expect(index).toBeGreaterThanOrEqual(0);
      expect(choice).toEqual({ id: choice.id, label: attributes.options[index] });
      return [id, choice] as const;
    });
    const actual = selected.map(([, choice]) => choice.id);
    if (!code) expect(actual).toEqual([args[1], args[3], args[5], args[7]]);
    else {
      expect(actual[0]).toBe("confirmed");
      expect(actual.slice(1), code).toEqual(defaults[code] ?? ["other", "other", "unknown"]);
    }
    expect(report).toEqual({
      protocol: "ofp/1", kind: "beta-draft", title: form.title, formUrl, ...(code ? { code } : {}),
      selections: Object.fromEntries(selected),
      markdownBody: fields.map(({ attributes, id }) => `### ${attributes.label}\n\n${report.selections[id].label}`).join("\n\n"),
      consentNotice: expect.stringContaining("Nothing was sent"),
    });
    expect(report.consentNotice).toContain("explicit consent");
  }
}, 15000);

test("explicit choices override code suggestions and pretty lists just the public choices and notice", () => {
  const partial = feedback(...draft, "--timing=delayed");
  expect(partial.status, partial.stderr).toBe(0);
  expect(JSON.parse(partial.stdout).selections).toMatchObject({
    widget: { id: "modal" }, action: { id: "tab" }, timing: { id: "delayed" },
  });
  const args = [...draft, "--control=tree", "--action", "shift-tab", "--timing=delayed"];
  const json = feedback(...args);
  expect(json.status, json.stderr).toBe(0);
  expect(feedback(...args, "--format=json").stdout).toBe(json.stdout);
  const report = JSON.parse(json.stdout);
  expect(report.selections).toMatchObject({
    outcome: { id: "missed" }, widget: { id: "tree" }, action: { id: "shift-tab" }, timing: { id: "delayed" },
  });
  const pretty = feedback(...args, "--format", "pretty");
  expect(pretty.status, pretty.stderr).toBe(0);
  const lines = pretty.stdout.trimEnd().split("\n");
  expect(lines).toHaveLength(7);
  expect(lines[0]).toBe(form.title);
  fields.forEach(({ id }, i) => expect(lines[i + 1]).toContain(report.selections[id].label));
  expect(lines.slice(-2)).toEqual([formUrl, report.consentNotice]);
}, 20000);

test("draft requires an explicit outcome and a complete observation without a code", () => {
  const flags = ["--outcome=confirmed", "--control=menu", "--action=arrows", "--timing=activation"];
  for (const missing of flags) {
    const result = feedback("draft", ...flags.filter(flag => flag !== missing));
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(missing.split("=")[0]!);
  }
  expect(feedback("draft", "--code=FOCUS_TRAP_ESCAPE").status).toBe(2);
  expect(feedback("draft", "--outcome=missed", "--code=constructor").status).toBe(2);
  for (const flag of ["--replay=false", "--browser=webkit", "--code=FOCUS_TRAP_ESCAPE", "--control=__proto__", "--action=toString"]) {
    expect(feedback(...draft, flag).status).toBe(2);
  }
  expect(feedback("gaps", "--outcome=missed").status).toBe(2);
  expect(feedback("pack", "unused", "--action=click").status).toBe(2);
}, 30000);

test("draft rejects codes that kiku never emits, even when every choice is supplied", () => {
  const choices = ["--outcome=false-alarm", "--control=button", "--action=tab", "--timing=initial"];
  expect(feedback("draft", ...choices, "--code=FOCUS_RING_INVISIBLE").status).toBe(0);
  for (const code of ["MISSING_FOCUS_RING", "TOOLTIP_DISMISS_BROKEN", "FORM_VALIDATION_SILENT"]) {
    const result = feedback("draft", ...choices, "--code", code);
    expect(result.status, code).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Invalid --code");
  }
}, 15000);

test("invalid feedback arguments never echo private values or unknown flag names", () => {
  const url = "https://corp.secret.local/admin";
  const token = "canary-token-9912";
  for (const args of [
    ["gaps", "--format", token], ["pack", "unused", "--" + token], [url],
    [...draft, url], [...draft, "--" + token], ["draft", "--code", url, "--outcome=missed"],
    ["draft", "--outcome=" + token, "--code=FOCUS_TRAP_ESCAPE"],
    ...["control", "action", "timing", "browser", "format"].map(name => [...draft, "--" + name, url]),
  ]) {
    const result = feedback(...args);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).not.toMatch(/secret|canary/);
  }
}, 30000);
