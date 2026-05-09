#!/usr/bin/env python3
"""Archive Daily Notes older than 10 days.

Moves files matching `YYYY-MM-DD.md` from `<vault>/Daily Notes/` to
`<vault>/Daily Notes/Archive/`. Skips anything already in Archive/ and
anything whose filename isn't a valid date.

Mirrors v1 vault-watcher's `archiveOldDailyNotes()`.
"""
from __future__ import annotations

import argparse
import logging
import re
import shutil
import sys
from datetime import date, timedelta
from pathlib import Path

ARCHIVE_AFTER_DAYS = 10
DATE_RE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})\.md$")

log = logging.getLogger("archive-daily-notes")


def parse_date(filename: str) -> date | None:
    m = DATE_RE.match(filename)
    if not m:
        return None
    try:
        return date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    except ValueError:
        return None


def archive(vault_root: Path) -> int:
    daily = vault_root / "Daily Notes"
    archive_dir = daily / "Archive"
    archive_dir.mkdir(parents=True, exist_ok=True)

    cutoff = date.today() - timedelta(days=ARCHIVE_AFTER_DAYS)
    moved = 0
    for entry in daily.iterdir():
        if entry.is_dir():
            continue  # skip Archive/ and any subfolders
        note_date = parse_date(entry.name)
        if note_date is None:
            continue
        if note_date >= cutoff:
            continue
        target = archive_dir / entry.name
        if target.exists():
            log.warning(
                "skipping %s: target %s already exists in Archive/",
                entry.name, target.name,
            )
            continue
        shutil.move(str(entry), str(target))
        log.info("archived %s", entry.name)
        moved += 1
    return moved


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
    if not (vault / "Daily Notes").is_dir():
        log.error("Daily Notes directory not found under %s", vault)
        return 1

    moved = archive(vault)
    log.info("archive run complete: %d files moved", moved)
    return 0


if __name__ == "__main__":
    sys.exit(main())
