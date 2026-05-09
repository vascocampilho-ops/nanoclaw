#!/usr/bin/env python3
"""Ensure today's Daily Note exists.

If `<vault>/Daily Notes/YYYY-MM-DD.md` is missing for today, create it from
`<vault>/Templates/Daily Note.md` (with `{{date}}` substituted), or from a
built-in skeleton if the template is absent.

Uses `O_CREAT | O_EXCL` to avoid races with concurrent bootstrap runs.

Mirrors v1 vault-watcher's `ensureDailyNoteExists()`.
"""
from __future__ import annotations

import argparse
import logging
import os
import sys
from datetime import date
from pathlib import Path

FALLBACK_TEMPLATE = "# {{date}}\n\n## Tasks\n\n## Notes\n"

log = logging.getLogger("bootstrap-daily-note")


def render(template_body: str, today: str) -> str:
    return template_body.replace("{{date}}", today)


def bootstrap(vault_root: Path) -> bool:
    today = date.today().isoformat()
    note = vault_root / "Daily Notes" / f"{today}.md"

    template = vault_root / "Templates" / "Daily Note.md"
    if template.is_file():
        body = render(template.read_text(), today)
    else:
        body = render(FALLBACK_TEMPLATE, today)

    note.parent.mkdir(parents=True, exist_ok=True)

    try:
        fd = os.open(note, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
    except FileExistsError:
        log.info("daily note already exists: %s", note.name)
        return False

    with os.fdopen(fd, "w") as fp:
        fp.write(body)
    log.info("created daily note: %s", note.name)
    return True


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--vault",
        default=str(Path.home() / "vault"),
        help="Path to the Obsidian vault root (default: ~/vault)",
    )
    args = parser.parse_args()

    logging.basicConfig(
        format="%(levelname)s %(name)s: %(message)s",
        level=logging.INFO,
        stream=sys.stderr,
    )

    vault = Path(args.vault)
    if not vault.is_dir():
        log.error("vault not found: %s", vault)
        return 1

    bootstrap(vault)
    return 0


if __name__ == "__main__":
    sys.exit(main())
