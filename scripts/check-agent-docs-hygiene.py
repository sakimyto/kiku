#!/usr/bin/env python3
"""Check documentation budgets, local links, and mirrored skills."""
from __future__ import annotations
import json
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parent.parent
MAX_DOCS_MD = 16
FEATURE_MAP = ROOT / "docs/FEATURE_MAP.md"
BAD_RE = re.compile(r"^docs/(?:superpowers|plans|execution-notes|drafts|proposals|reports)/|(?:^|[/._-])(?:meetings?|minutes|mtg|議事録|transcript|conversation-history)(?:[._/-]|$)", re.I)


def check_links(source: Path, errs: list[str]) -> None:
    name = source.relative_to(ROOT)
    if not source.is_file():
        errs.append(f"missing {name}")
        return
    # Use Bun's Markdown parser so references work and code examples stay inert.
    result = subprocess.run(
        ["bun", "--no-env-file", "-e", """
            const links = [], images = [];
            Bun.markdown.render(await Bun.stdin.text(), {
                link(text, { href }) { links.push(href); return text; },
                image(text, { src }) { images.push(src); return text; },
            });
            console.log(JSON.stringify({ links, images }));
        """],
        input=source.read_bytes(), stdout=subprocess.PIPE, check=True,
    )
    refs = json.loads(result.stdout)
    if source == ROOT / "AGENTS.md" and "docs/FEATURE_MAP.md" not in refs["links"]:
        errs.append("AGENTS.md must link to docs/FEATURE_MAP.md")
    for link in refs["links"] + refs["images"]:
        url = urlsplit(link)
        if url.scheme or url.netloc or not url.path:
            continue
        target = (source.parent / unquote(url.path)).resolve()
        if not target.is_relative_to(ROOT) or not target.exists():
            errs.append(f"{name}: invalid local link {link}")


def check_skills(errs: list[str]) -> None:
    agents = ROOT / ".agents/skills"
    claude = ROOT / ".claude/skills"
    if not any(path.exists() or path.is_symlink() for path in (agents, claude)):
        return
    if not agents.is_dir() or not claude.is_dir():
        errs.append("both .agents/skills and .claude/skills must exist")
        return
    for mirror, original in ((agents, claude), (claude, agents)):
        if mirror.is_symlink():
            if mirror.readlink() != Path("..") / original.relative_to(ROOT):
                errs.append(f"{mirror.relative_to(ROOT)} must link to ../{original.relative_to(ROOT)}")
            return
    paths = {
        p.relative_to(base)
        for base in (agents, claude)
        for p in base.rglob("*")
        if p.is_file()
    }
    for path in sorted(paths):
        left, right = agents / path, claude / path
        if not left.is_file() or not right.is_file() or left.read_bytes() != right.read_bytes():
            errs.append(f"skill mirrors differ: {path}")


def main() -> int:
    errs: list[str] = []
    agents, claude = ROOT / "AGENTS.md", ROOT / "CLAUDE.md"
    check_links(agents, errs)
    check_links(FEATURE_MAP, errs)
    check_skills(errs)
    if agents.is_file() and claude.is_file() and claude.stat().st_size > 450:
        errs.append(f"CLAUDE.md exceeds 450B pointer budget ({claude.stat().st_size}B)")
    docs = ROOT / "docs"
    ledger = docs / "request-ledger.md"
    if ledger.is_file():
        first: dict[str, int] = {}
        section = ""
        for line, row in enumerate(ledger.read_text(encoding="utf-8").splitlines(), 1):
            if row.startswith("## "):
                section = row[3:].strip()
            # Later evidence tables can refer back to an existing request.
            if section not in {"依頼一覧", "ユーザー待ちの判断"}:
                continue
            match = re.match(r"^\|\s*(KIKU-[RU]-\d+)\s*\|", row)
            if match:
                key = match.group(1)
                if key in first:
                    errs.append(f"duplicate {key} in request-ledger.md at lines {first[key]} and {line}")
                else:
                    first[key] = line
    if docs.is_dir():
        files = sorted(md for md in docs.rglob("*.md") if md.is_file())
        if len(files) > MAX_DOCS_MD:
            errs.append(f"docs contains {len(files)} Markdown files (limit {MAX_DOCS_MD})")
        for md in files:
            rel = md.relative_to(ROOT).as_posix()
            if BAD_RE.search(rel):
                errs.append(f"disallowed throwaway/meeting markdown: {rel}")
    if agents.exists() and agents.stat().st_size > 2400:
        errs.append(f"AGENTS.md exceeds 2400B ({agents.stat().st_size}B)")
    if errs:
        for e in errs:
            print(f"FAIL: {e}", file=sys.stderr)
        return 1
    print(f"{ROOT.name}: agent docs hygiene OK")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
