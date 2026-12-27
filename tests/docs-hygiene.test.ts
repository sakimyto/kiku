import { expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("the docs guard checks real links, nested Markdown files, and skill mirrors", () => {
  const root = mkdtempSync(join(tmpdir(), "kiku-docs-"));
  const script = "scripts/check-agent-docs-hygiene.py";
  const write = (path: string, text: string) => writeFileSync(join(root, path), text);
  const check = () => Bun.spawnSync(["python3", script], { cwd: root }).exitCode;
  try {
    mkdirSync(join(root, "scripts"));
    copyFileSync(join(import.meta.dir, "..", script), join(root, script));
    mkdirSync(join(root, "docs/nested"), { recursive: true });
    const link = "[Feature Map](docs/FEATURE_MAP.md)";
    write("AGENTS.md", link);
    expect(check()).toBe(1);
    write("docs/FEATURE_MAP.md", "[Guide](../AGENTS.md#guide) [Folder](nested/)\n```\n[Example](missing)\n```");
    expect(check()).toBe(0);
    write("AGENTS.md", "!" + link);
    expect(check()).toBe(1);
    write("AGENTS.md", link + " [Broken](missing)");
    expect(check()).toBe(1);
    write("AGENTS.md", link);
    write("docs/FEATURE_MAP.md", "[Missing][ref]\n\n[ref]: nested/missing.md");
    expect(check()).toBe(1);
    write("docs/FEATURE_MAP.md", "[Guide](../AGENTS.md)");
    for (const base of [".agents", ".claude"]) {
      mkdirSync(join(root, base, "skills"), { recursive: true });
      write(base + "/skills/SKILL.md", base);
    }
    expect(check()).toBe(1);
    write(".claude/skills/SKILL.md", ".agents");
    for (let i = 1; i < 16; i++) write(`docs/nested/${i}.md`, "");
    expect(check()).toBe(0);
    write("docs/nested/extra.md", "");
    expect(check()).toBe(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
